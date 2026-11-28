# API image. The same image runs the workers and jobs with another command, e.g.
#   docker run --env-file .env learning-backend npm run worker:notifications
# Debian slim rather than Alpine: bcrypt ships prebuilt glibc binaries, so no compiler is needed.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Runtime code, migrations/seeds for `npm run db:migrate` / `db:seed`, and the OpenAPI file served at /openapi.yaml.
# Include learner-facing audio only. Imports run from a developer machine.
COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
COPY seeds ./seeds
COPY docs/openapi.yaml ./docs/openapi.yaml
COPY data/curriculum/foundation/audio ./data/curriculum/foundation/audio

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
