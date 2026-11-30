# One image for the monorepo; two targets: `api` and `web`.
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@9.15.0
WORKDIR /app

# Install dependencies with only the manifests first (better layer caching).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/shared/package.json packages/shared/
COPY packages/voice/package.json packages/voice/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/api/prisma apps/api/prisma
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @saavdhan/api exec prisma generate

# ---------------------------------------------------------------- API
FROM base AS api
ENV NODE_ENV=development PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --retries=30 CMD node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "docker/api-start.sh"]

# ---------------------------------------------------------------- Web
FROM base AS web
ENV WEB_HOST=0.0.0.0 WEB_PORT=5173
RUN pnpm --filter @saavdhan/web build
EXPOSE 5173
CMD ["pnpm", "--filter", "@saavdhan/web", "exec", "vite", "preview"]
