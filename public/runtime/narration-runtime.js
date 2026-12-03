console.info("[Test Worker] Started successfully");

self.onmessage = function (event) {
  console.info("[Test Worker] Received:", event.data);

  if (event.data.type === "initialize") {
    self.postMessage({
      type: "status",
      status: "ready",
    });
  } else {
    self.postMessage({
      type: "error",
      message: "This is a diagnostic worker only.",
    });
  }
};
