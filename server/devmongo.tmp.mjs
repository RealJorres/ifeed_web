import { MongoMemoryServer } from 'mongodb-memory-server';
const m = await MongoMemoryServer.create({ instance: { port: 27017, dbPath: process.argv[2], storageEngine: 'wiredTiger' } });
console.log('dev mongo at', m.getUri());
setInterval(() => {}, 1 << 30);
