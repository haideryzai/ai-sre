# Backend (Node/Express). Built from the repo root so the npm workspace layout
# (root lockfile + shared/) stays intact:
#   docker build -f backend/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo

# Every workspace manifest must be present for `npm ci` to validate the lockfile.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --include-workspace-root --workspace shared --workspace backend

COPY shared shared
COPY backend backend
# tsc emits JS only; the migration runner reads .sql from beside its own file.
RUN npm -w shared run build \
 && npm -w backend run build \
 && cp -r backend/src/db/migrations backend/dist/db/migrations

FROM node:24-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev --include-workspace-root --workspace shared --workspace backend \
 && npm cache clean --force
COPY --from=build /repo/shared/dist shared/dist
COPY --from=build /repo/backend/dist backend/dist

USER node
EXPOSE 4000
CMD ["node", "backend/dist/index.js"]
