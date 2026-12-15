import { PassThrough } from "node:stream";

import type { AppLoadContext, EntryContext, HandleDataRequestFunction, ServerInstrumentation } from "react-router";
import { createReadableStreamFromReadable } from "@react-router/node";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import type { RenderToPipeableStreamOptions } from "react-dom/server";
import { renderToPipeableStream } from "react-dom/server";
import {
  appendServerTiming, createRequestTiming, currentTiming, logTiming, recordFlag, recordSpan, runWithTiming, serverTimingHeader,
} from "./lib/server-timing.server";

export const streamTimeout = 5_000;

/**
 * Per-request timing. The request wrapper opens the timing scope; route wrappers record each
 * loader and action. Both only observe: they call the handler once and never delay it.
 */
export const instrumentations: ServerInstrumentation[] = [{
  handler(handler) {
    handler.instrument({
      async request(handle, { request }) {
        const timing = createRequestTiming();
        const { pathname } = new URL(request.url);
        const kind = pathname.endsWith(".data") ? "data" : "request";
        const result = await runWithTiming(timing, handle);
        logTiming(timing, {
          method: request.method, kind, route: timing.flags.get("route") ?? null,
          status: result.status, ms: Math.round(performance.now() - timing.start),
        });
      },
    });
  },
  route(route) {
    route.instrument({
      async loader(handle, { pattern }) {
        const started = performance.now();
        await handle();
        recordSpan("loader", performance.now() - started);
        const timing = currentTiming();
        // The deepest matched route names the request in logs (a pattern, never the URL).
        if (timing && (timing.flags.get("route")?.length ?? 0) <= pattern.length) recordFlag("route", pattern || "/", timing);
      },
      async action(handle) {
        const started = performance.now();
        await handle();
        recordSpan("action", performance.now() - started);
      },
    });
  },
}];

/** Client navigations (`.data` requests) report the same aggregate timings. */
export const handleDataRequest: HandleDataRequestFunction = (response) => {
  if (response.status < 400) appendServerTiming(response.headers);
  const timing = currentTiming();
  if (!timing || !response.body) {
    timing?.markStarted();
    return response;
  }
  let first = true;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      if (first) { first = false; startedAfterFlush(timing); }
    },
    flush() { timing.markStarted(); },
  }));
  return new Response(body, response);
};

/**
 * Marks the response as started one macrotask after its first chunk was produced: the stream
 * hops to the socket (stream reads, writes) run on microtasks and ticks before that, so deferred
 * CPU-bound work (see responseStarted) cannot hold back the first byte.
 */
function startedAfterFlush(timing: { markStarted(): void }) {
  setImmediate(() => timing.markStarted());
}

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: AppLoadContext,
) {
  const timing = currentTiming();
  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === "HEAD") {
    timing?.markStarted();
    return new Response(null, {
      status: responseStatusCode,
      headers: responseHeaders,
    });
  }

  const renderStarted = performance.now();

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    let userAgent = request.headers.get("user-agent");

    // Ensure requests from bots and SPA Mode renders wait for all content to load before responding
    // https://react.dev/reference/react-dom/server/renderToPipeableStream#waiting-for-all-content-to-load-for-crawlers-and-static-generation
    let readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode
        ? "onAllReady"
        : "onShellReady";

    // Abort the rendering stream after the `streamTimeout` so it has time to
    // flush down the rejected boundaries
    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => abort(),
      streamTimeout + 1000,
    );

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} />,
      {
        // Deferred work waits for the shell (see responseStarted), also when the response
        // itself waits for all content (crawlers): otherwise that wait could never end.
        onShellReady() {
          if (readyOption === "onShellReady") ready();
          // A crawler's response waits for all content, which may itself wait for this.
          else timing?.markStarted();
        },
        onAllReady() {
          if (readyOption === "onAllReady") ready();
        },
        onShellError(error: unknown) {
          timing?.markStarted();
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          // Log streaming rendering errors from inside the shell.  Don't log
          // errors encountered during initial shell rendering since they'll
          // reject and get logged in handleDocumentRequest.
          if (shellRendered) {
            console.error(error);
          }
        },
      },
    );

    function ready() {
      shellRendered = true;
      let bytes = 0;
      const body = new PassThrough({
        transform(chunk: Buffer, _encoding, callback) {
          if (bytes === 0 && timing) startedAfterFlush(timing);
          bytes += chunk.length;
          callback(null, chunk);
        },
        final(callback) {
          timing?.markStarted();
          // Clear the timeout to prevent retaining the closure and memory leak
          clearTimeout(timeoutId);
          timeoutId = undefined;
          // Deferred data (the opening production) finishes streaming after the first byte.
          if (timing) logTiming(timing, {
            kind: "document-complete", route: timing.flags.get("route") ?? null,
            streamMs: Math.round(performance.now() - renderStarted), bytes,
          });
          callback();
        },
      });
      const stream = createReadableStreamFromReadable(body);

      responseHeaders.set("Content-Type", "text/html");
      // Error pages carry no timings: cache outcomes are recorded before authorization completes.
      if (timing && responseStatusCode < 400) {
        const shell = performance.now() - renderStarted;
        responseHeaders.append("Server-Timing", serverTimingHeader(timing, {
          shell, app: performance.now() - timing.start,
        }));
      }

      pipe(body);

      resolve(
        new Response(stream, {
          headers: responseHeaders,
          status: responseStatusCode,
        }),
      );
    }
  });
}
