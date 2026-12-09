# MultiWeather standalone server.
# Settings can be passed via SMU_ environment variables (SMU_multiweather_auth_myclient=token, for example),
# or by mounting a settings.secret.json file at /app/settings.secret.json.

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig-build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/lib ./lib
COPY package.json settings*.json homepage.html ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "lib/cli.js"]
