# Built once, on the machine's own processor: the result is plain JavaScript for every processor.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts && mkdir /data

FROM node:24-alpine
ENV NODE_ENV=production HOME=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# No RUN from here on, so another processor's image needs no emulation.
COPY --from=build --chown=node:node /data /data
USER node
VOLUME /data
ENTRYPOINT ["node", "/app/dist/bin.js"]
CMD ["--help"]
