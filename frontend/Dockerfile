# Frontend (Vite SPA) served by nginx. Built from the repo root so the workspace
# lockfile resolves:
#   docker build -f frontend/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo

COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --include-workspace-root --workspace frontend

COPY frontend frontend
RUN npm -w frontend run build

FROM nginx:1.27-alpine AS runtime
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/frontend/dist /usr/share/nginx/html
EXPOSE 80
