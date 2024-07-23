const { MongoClient, ObjectId } = require('mongodb');
const functions = require('@google-cloud/functions-framework');
const cors = require('cors')({ origin: true });
require('dotenv').config();

const uri = process.env.MONGO_URI;
const client = new MongoClient(uri, { useNewUrlParser: true, useUnifiedTopology: true });

async function connectToDatabase() {
  try {
    if (!client.isConnected()) {
      await client.connect();
    }
    console.log('Connected to MongoDB');
    return client.db('peekapoo').collection('story');
  } catch (error) {
    console.error('Error connecting to MongoDB:', error);
    throw new Error('Failed to connect to MongoDB');
  }
}

functions.http('story', async (req, res) => {
  cors(req, res, async () => {
    try {
      const collection = await connectToDatabase();

      if (req.method === 'POST') {
        const { storyid, playername, found } = req.body;
        //const result = await collection.insertOne({ playername, objects, timestamp: new Date() });
        let story = await collection.findOne({ _id : new ObjectId(storyid)});
        if(!story["accomplishments"][playername]){
          story["accomplishments"][playername] = [];
        }
        story["accomplishments"][playername].push(found);
        const index = story["progress"].indexOf(found);
        if (index > -1) {
          story["progress"].splice(index, 1);
        }
        if(story["progress"].length == 0){
          story["missioncomplete"] = true;
        }
        const updateresult = await collection.findOneAndReplace(
          { _id : new ObjectId(storyid)},
          story
        );
        console.log("posstt   ", storyid, playername, found,story,updateresult );
        res.status(200).json(story);
      } else if (req.method === 'GET') {
        const storyid = req.query["storyid"];
        const story = await collection.findOne({ _id : new ObjectId(storyid)});
        console.log("getttt  ", story, storyid);
        res.status(200).json(story);
      } else {
        res.status(405).send('Method Not Allowed');
      }
    } catch (error) {
      console.error('Error handling request:', error);
      res.status(500).send('Internal Server Error');
    }
  });
});
