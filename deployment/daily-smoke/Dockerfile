FROM node:22-slim
WORKDIR /app
COPY run.mjs web.mjs integrations.mjs services.mjs ./
USER node
CMD ["node", "run.mjs"]
