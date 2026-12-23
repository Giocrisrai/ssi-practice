# Práctica SSI: solo Node.js, sin dependencias. Uso: docker compose run --rm ssi
FROM node:24-slim
WORKDIR /practica
COPY . .
USER node
CMD ["node", "demo.js"]
