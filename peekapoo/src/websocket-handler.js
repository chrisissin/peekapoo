const WebSocket = require('ws');
const { MongoClient, ObjectId } = require('mongodb');
const rooms = new Map();

module.exports = (wss, db) => {
    wss.on('connection', (ws) => {
        console.log('WebSocket client connected');
        ws.rooms = new Set();
        
        ws.on('message', async (message) => {
            const data = JSON.parse(message);
        
            ws.rooms = new Set();
            console.log('Received:', data);

            switch (data.type) {
                case 'join':
                    joinRoom(ws, data.storyid, data.playername);
                    break;
                case 'leave':
                    leaveRoom(ws, data.storyid);
                    break;
                case 'message':
                    broadcastToRoom(data.storyid, data);
                    break;
            }
        });    

        ws.on('close', () => {
            console.log('Client disconnected');
            // Remove client from all rooms
            ws.rooms.forEach(room => {
                if (rooms.has(room)) {
                    rooms.get(room).delete(ws);
                }
            });
        });
    });    
    
    const storycollection = db.collection('story');

    async function joinRoom(ws, room, playername) {
        //console.log(" join room : ", rooms,room)
        if (!rooms.has(room)) {
            rooms.set(room, new Set());
        }
        rooms.get(room).add(ws);
        ws.rooms.add(room);
        const story = await storycollection.findOne({ _id : new ObjectId(room)});
        story.messagtoplayer = " " + playername + " joined ";
        rooms.get(room).forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                client.send(JSON.stringify({ room, story }));
            }
        });
    }
    
    function leaveRoom(ws, room) {
        if (rooms.has(room)) {
            rooms.get(room).delete(ws);
            ws.rooms.delete(room);
        }
    }
    
    async function broadcastToRoom(room, message) {
        console.log("broadcaast ", room, message);
        
        const story = await storycollection.findOne({ _id : new ObjectId(room)});
        if(message.playername && message.found){
            story.messagefromplayer = message.playername;
            story.messagtoplayer = " " + message.playername + " found " + message.found ;
        }
        if (rooms.has(room)) {
            rooms.get(room).forEach(client => {
                if (client.readyState === WebSocket.OPEN) {
                    client.send(JSON.stringify({ room, story }));
                }
            });
        }
    }
    
  };


