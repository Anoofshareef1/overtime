
  # Overtime tracking app

  This is a code bundle for Overtime tracking app. The original project is available at https://www.figma.com/design/XK036HYmcF42XiEmhmUJui/Overtime-tracking-app.

  ## Running the code

  Run `pnpm install` to install the dependencies.

  Run `npm run dev` to start the development server.

  ## Deploying to Netlify

  Import this repository into Netlify. The included `netlify.toml` configures Netlify to run `npm run build`, publish the `dist` directory, and serve the app shell for direct browser loads.

  After deployment, open the live HTTPS URL on iOS Safari and choose Share > Add to Home Screen. On Android Chrome, open the URL and choose Install app (or Add to Home screen). PWA installation requires HTTPS, which Netlify provides automatically on the default `netlify.app` URL and custom domains with Netlify SSL enabled.

  ## Multi-user setup with Supabase

  This app supports per-user records when you add a Supabase project and set these environment variables in Netlify:

  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_ANON_KEY`

  Copy `.env.example` to `.env.local` and fill in your values during local development. The app will fall back to browser local storage when Supabase is not configured.

  Create the following table in Supabase SQL:

  ```sql
  create table if not exists overtime_state (
    user_id uuid primary key references auth.users(id) on delete cascade,
    data jsonb not null default '{}'::jsonb,
    created_at timestamptz default now(),
    updated_at timestamptz default now()
  );

  create or replace function update_overtime_state_updated_at()
  returns trigger as $$
  begin
    new.updated_at = now();
    return new;
  end;
  $$ language plpgsql;

  drop trigger if exists overtime_state_updated_at on overtime_state;
  create trigger overtime_state_updated_at
  before update on overtime_state
  for each row
  execute function update_overtime_state_updated_at();
  ```

  # overtime
