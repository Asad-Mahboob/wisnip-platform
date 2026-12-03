# Wisnip foundation
Node 22 recommended. Run `npm install`, copy `.env.example` to `.env`, fill in existing Supabase URL and publishable (or legacy anon) key, and run `npm run dev`. Open http://localhost:5173. No database migrations are included or needed for this foundation. Never use a service-role key here.

Enable Google provider in Supabase if not already enabled. Add http://localhost:5173/auth/callback to Supabase Auth redirect allowlist. For production set APP_ORIGIN and add the matching callback URL. Keep the Google provider's existing Supabase callback configuration. Run `npm run typecheck` and `npm run build` before deployment. Commit the generated package-lock.json after installation.

Theme colors are centralized in app/app.css; exact historical colors were not available, so these are provisional. The seven original token names and --public-* aliases are retained. Tailwind usage: bg-page, bg-surface, text-text, text-muted, border-border, text-accent. The theme selector persists locally and follows system changes in system mode.

The homepage is a temporary connection/auth/theme smoke-test screen. No admin authorization or admin routes yet. Add verified admin authorization before creating protected features. No existing project data has been modified. Dependencies are pinned to a baseline; installation/build and real OAuth testing were not possible in the generation environment. Review dependency updates/audit after installation.
