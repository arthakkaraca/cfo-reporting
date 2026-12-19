const forbidden = () => { throw new Error("Network access is forbidden in monthly financial offline tests"); };
globalThis.fetch = forbidden;
require("node:net").Socket.prototype.connect = forbidden;
