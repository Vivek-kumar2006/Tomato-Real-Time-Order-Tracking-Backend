FROM node:22-bookworm
WORKDIR /app
COPY package*.json ./
COPY prisma ./prisma
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build && npm test
USER node
CMD ["sh","-c","export JWT_SECRET=\"${JWT_SECRET:-$(cat /keys/jwt)}\" && npx --no-install prisma migrate deploy && exec node dist/server.js"]
