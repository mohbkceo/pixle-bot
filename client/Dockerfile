# Admin web app: static build served by nginx, which also proxies /api to the API container so
# the UI, admin API and Telegram webhook keep one public origin.
#   docker build -f client/Dockerfile -t nessrin-web .      (build context: repository root)

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace=client
# The UI imports the shared validation schemas from the server workspace.
COPY server/src/shared server/src/shared
COPY client ./client
RUN npm run build --workspace=client

FROM nginx:1.27-alpine
ENV PORT=80 \
    API_UPSTREAM=http://api:4000 \
    TRUST_RAILWAY_PROXY=false \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    NGINX_ENVSUBST_FILTER="^(PORT|API_UPSTREAM|TRUST_RAILWAY_PROXY|NGINX_LOCAL_RESOLVERS)$"
COPY --chmod=755 client/nginx/19-validate-proxy-env.sh /docker-entrypoint.d/19-validate-proxy-env.sh
COPY client/nginx/default.conf.template /etc/nginx/templates/default.conf.template
RUN rm /etc/nginx/conf.d/default.conf
COPY client/nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/client/dist /usr/share/nginx/html
EXPOSE 80
