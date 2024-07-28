FROM node:14

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm install

COPY src ./src
COPY public ./public
COPY .env ./

EXPOSE 8080

CMD ["node", "src/server.js"]