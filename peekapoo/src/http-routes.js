const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const router = express.Router();

module.exports = (db) => {
  router.get('/api/data', async (req, res) => {
    const collection = db.collection('your_collection');
    const data = await collection.find({}).toArray();
    res.json(data);
  });

  router.post('/api/data', async (req, res) => {
    const collection = db.collection('your_collection');
    const result = await collection.insertOne(req.body);
    res.json(result);
  });

  router.post('/user', async (req, res) => {
    const username = req.query["username"];
    const collection = db.collection('users');
    const user = await collection.findOne({ _id : new ObjectId(username)});
    console.log("getttt  ", user, username);
    res.status(200).json(user);
  });

  router.get('/story', async (req, res) => {
    const storyid = req.query["storyid"];
    const collection = db.collection('story');
    const story = await collection.findOne({ _id : new ObjectId(storyid)});
    console.log("getttt  ", story, storyid);
    res.status(200).json(story);
  });

  router.post('/missioncomplete', async (req, res) =>{
    console.log(" missioncomplete : ", req.body);
    const { storyid, playername } = req.body;
    const collection = db.collection('story');
    let story = await collection.findOne({ _id : new ObjectId(storyid)});
    let rad = Math.floor(Math.random(0,story.gifts.length));
    const gift = story.gifts[rad]|| null;
    story.messagtoplayer = " Mission Complete, you recived "+ gift || " " ;
    res.status(200).json(story);
    // todo update user inventory
    //const playercollection = db.collection('player');
  });

  router.post('/found', async (req, res) =>{
    const { storyid, playername, found } = req.body;
    //const result = await collection.insertOne({ playername, objects, timestamp: new Date() });
    const collection = db.collection('story');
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
      story["missioncompleteby"] = playername;
    }
    const updateresult = await collection.findOneAndReplace(
      { _id : new ObjectId(storyid)},
      story
    );
    //console.log("posstt   ", storyid, playername, found,story,updateresult );
    res.status(200).json(story);  
  });

  router.get('/chapters', async (req, res) =>{
    const collection = db.collection('chapter');
    const chapters = await collection.find().toArray();
    console.log(chapters)
    res.status(200).json(chapters);
  });

  router.post('/reset', async (req, res) =>{
    const { objectives } = req.body;
    //const result = await collection.insertOne({ playername, objects, timestamp: new Date() });
    let storyid= "669b4e0736ea0a6812de60e8";
    const collection = db.collection('story');
    let story = await collection.findOne({ _id : new ObjectId(storyid)});
    story["accomplishments"] = {};
    story["missioncomplete"] = false;
    if(objectives) {
        let objectivesary = objectives.split(',');
        story["objective"] = objectivesary;
        story["progress"] = objectivesary;
    }
    const updateresult = await collection.findOneAndReplace(
      { _id : new ObjectId(storyid)},
      story
    );
    //console.log("posstt   ", storyid, playername, found,story,updateresult );
    res.status(200).json(story);  
  });


  return router;
};
