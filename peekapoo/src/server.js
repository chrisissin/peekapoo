const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const { connectToDatabase } = require('./db');
const httpRoutes = require('./http-routes');
const setupWebSocket = require('./websocket-handler');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
// Add this line near the top of the file
const path = require('path');

// Add this line after app.use(cors());
app.use(express.static(path.join(__dirname, '../public')));

app.use(cors());  // Enable CORS for all routes
app.use(express.json());

async function startServer() {
  const db = await connectToDatabase();
  
  app.use(httpRoutes(db));
  setupWebSocket(wss, db);

  const port = process.env.PORT || 8080;
  server.listen(port, () => {
    console.log(`Server running on port ${port}`);
  });
}

startServer();