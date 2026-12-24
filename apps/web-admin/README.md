# The hospital's screens

React, Vite and Tailwind. `pnpm dev` in the main folder starts it on <http://localhost:5173> together with the API it talks to (`/api` is passed on to port 4000).

- `src/pages`: one file or folder for each menu entry. `src/components`: shared parts. `src/lib`: calling the API, times, tax, types.
- Texts are plain English for people at a busy desk, in sentence case. Say only what the program does.
- `pnpm --filter @hms/web-admin build` checks the types and makes `dist`. `infra/nginx` serves it.
