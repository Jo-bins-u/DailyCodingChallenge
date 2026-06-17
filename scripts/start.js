require("dotenv").config();
const net = require("net");

const preferredPort = Number(process.env.PORT || 3001);

function canUsePort(port) {
  return new Promise(resolve => {
    const server = net.createServer();

    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port);
  });
}

async function findPort(startPort) {
  for (let port = startPort; port < startPort + 50; port += 1) {
    if (await canUsePort(port)) return port;
  }

  throw new Error(`No free port found from ${startPort} to ${startPort + 49}`);
}

findPort(preferredPort)
  .then(port => {
    process.env.PORT = String(port);
    require("../server");
  })
  .catch(err => {
    console.error(err.message);
    process.exit(1);
  });
