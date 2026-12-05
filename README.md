# Wisnip foundation
Node 22 recommended. Run `npm install`, copy `.env.example` to `.env`, fill in existing Supabase URL and publishable (or legacy anon) key, and run `npm run dev`. Open http://localhost:5173. No database migrations are included or needed for this foundation. Never use a service-role key here.

Enable the Google provider in Supabase and allowlist the exact callback URLs you use. For local development this is `http://localhost:5173/auth/callback`. For a local production build started with `npm start` it is `http://localhost:3000/auth/callback`. Keep the Google provider's existing Supabase callback configuration.

Leave `APP_ORIGIN` empty for loopback use. A loopback setting from an older `.env` also allows the app to use the exact loopback scheme, host and port serving the request. For deployments set `APP_ORIGIN` to the browser-facing origin, such as `https://wisnip.example`, and allowlist its `/auth/callback` URL. Behind a reverse proxy, use the external HTTPS origin even if the application receives HTTP internally. Use `npm start` to apply the deployment host to React Router at startup. Mutation checks use the configured deployment origin and ignore forwarding headers.

Run `npm run typecheck` and `npm run build` before deployment. Commit the generated package-lock.json after installation.

On Vercel, set `APP_ORIGIN` for the target environment before building and keep the same value at runtime. React Router embeds that exact host in its build-time allowlist, and Wisnip checks the full origin at runtime. Use a single browser-facing URL per environment and allowlist that URL’s `/auth/callback` in Supabase.

Theme colors are centralized in app/app.css; exact historical colors were not available, so these are provisional. The seven original token names and --public-* aliases are retained. Tailwind usage: bg-page, bg-surface, text-text, text-muted, border-border, text-accent. The theme selector persists locally and follows system changes in system mode.

The homepage is a temporary connection/auth/theme smoke-test screen. No admin authorization or admin routes yet. Add verified admin authorization before creating protected features. No existing project data has been modified. Dependencies are pinned to a baseline; installation/build and real OAuth testing were not possible in the generation environment. Review dependency updates/audit after installation.
