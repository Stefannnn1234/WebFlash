#!/usr/bin/env bash
# Prints the link to WebFlash when the codespace opens.
if [ -n "${CODESPACE_NAME:-}" ]; then
  url="https://${CODESPACE_NAME}-8080.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
else
  url="http://localhost:8080"
fi
printf '\n  WebFlash is running. Open it in Chrome or Edge:\n\n  \033[1;4m%s\033[0m\n\n  (Click the link while holding Cmd or Ctrl; on a phone, tap it. Keep this tab open.)\n\n' "$url"
