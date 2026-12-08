# QUADE Assist production setup on Vercel

QUADE Connect's Vercel configuration routes `/api/*` to the FastAPI backend and the remaining paths to the Vite frontend. The frontend uses a same-origin API URL when `VITE_API_URL` is unset, which is the expected setup for this single Vercel deployment.

## Vercel environment variables

Set these in the Vercel project's **Settings → Environment Variables** for Production (and Preview/Development if those environments should use the assistant). Set the existing Supabase values to the same project used by the application.

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | Existing Supabase project URL (backend only) |
| `SUPABASE_PUBLISHABLE_KEY` | Existing Supabase publishable/anon key (backend only; user requests remain subject to RLS) |
| `AI_PROVIDER` | `groq` |
| `AI_API_KEY` | Groq API key, entered as a sensitive backend environment variable |
| `AI_API_URL` | `https://api.groq.com/openai/v1/chat/completions` |
| `AI_MODEL` | `openai/gpt-oss-20b` |
| `AI_TIMEOUT_SECONDS` | `45` |

For the current same-deployment Services routing, leave `VITE_API_URL` unset so requests use the deployment origin and the `/api/*` rewrite reaches FastAPI. The frontend Supabase variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`) remain public browser configuration and should match the existing app configuration. Never place `AI_API_KEY` in a `VITE_*` variable or frontend file.

After saving variables, redeploy the Vercel deployment. Verify `https://<your-domain>/api/health` reports `assistant.configured: true`; this check reports configuration status only and never returns the key. Then sign in and send a real question in QUADE Assist.

## If frontend and backend are separate Vercel projects

Set the frontend's `VITE_API_URL` to the backend's HTTPS origin (without `/api`). Set the backend's `FRONTEND_URL` and `ALLOWED_ORIGINS` to the exact frontend origin, for example `https://app.example.com`. Do not use a wildcard origin with authenticated requests. Redeploy both projects after changing variables.

## Provider changes

Groq is the default provider. To switch to OpenAI, set `AI_PROVIDER=openai`, `AI_API_URL=https://api.openai.com/v1/chat/completions`, `AI_MODEL=gpt-4o-mini`, and provide the OpenAI key as the backend-only `AI_API_KEY`; redeploy afterward.

## Runtime notes

The FastAPI service is configured with a 90-second maximum function duration. The assistant's provider timeout is 45 seconds. Document uploads are limited to 4 MB to leave room for multipart overhead under Vercel's standard function request-body limit. Chat responses stream over Server-Sent Events; the assistant only receives workplace data fetched using the current user's bearer token, leaving Supabase RLS and existing role filters in force.

The repository configuration and local checks do not prove that a Vercel project has these environment variables or that a production deployment is live. A production conversation can only be verified after the key is added in Vercel and that deployment is redeployed.
