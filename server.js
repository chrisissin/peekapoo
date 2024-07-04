// server.js
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

app.use(express.static(path.join(__dirname, 'public')));

const game = {
    players: {},
    currentMission: null,
    missions: {
        "Ancient Egypt": ["pyramid", "cat", "papyrus"],
        "Renaissance": ["paint brush", "canvas", "sculpture", "book"],
        "Industrial Revolution": ["gear", "fabric", "coal"],
        "Information Age": ["keyboard", "screen", "mouse", "USB stick"]
    },
    storylines: {
        "Ancient Egypt": "The Chronovores are threatening the legacy of the pharaohs! We must secure key objects to preserve this crucial period of human history.",
        "Renaissance": "The great works of da Vinci and his contemporaries are at risk! Find the objects that represent the artistic and intellectual revolution of this era.",
        "Industrial Revolution": "The dawn of modern industry is under attack! We need to protect the inventions that changed the course of human progress.",
        "Information Age": "The digital revolution is being erased from time! Secure the objects that symbolize the rapid technological advancements of our era."
    }
};

function startNewMission() {
    const missionKeys = Object.keys(game.missions);
    game.currentMission = missionKeys[Math.floor(Math.random() * missionKeys.length)];
    const objects = game.missions[game.currentMission];
    
    Object.keys(game.players).forEach((playerId, index) => {
        game.players[playerId].object = objects[index % objects.length];
        game.players[playerId].score = 0;
    });

    return {
        mission: game.currentMission,
        storyline: game.storylines[game.currentMission],
        players: game.players
    };
}

io.on('connection', (socket) => {
    console.log('New client connected');

    socket.on('join', () => {
        game.players[socket.id] = { object: null, score: 0 };
        
        if (Object.keys(game.players).length >= 2) {
            const missionData = startNewMission();
            io.emit('missionStart', missionData);
        } else {
            socket.emit('waitingForPlayers');
        }
    });

    socket.on('objectFound', () => {
        if (game.players[socket.id].object) {
            game.players[socket.id].object = null;
            game.players[socket.id].score += 1;

            if (Object.values(game.players).every(player => player.object === null)) {
                io.emit('missionComplete', game.players);
                setTimeout(() => {
                    const missionData = startNewMission();
                    io.emit('missionStart', missionData);
                }, 3000);
            } else {
                io.emit('playerUpdate', game.players);
            }
        }
    });

    socket.on('disconnect', () => {
        console.log('Client disconnected');
        delete game.players[socket.id];
        if (Object.keys(game.players).length < 2) {
            game.currentMission = null;
            io.emit('waitingForPlayers');
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
