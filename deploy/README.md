# deploy

Deployment config for the platform. Filled in by B8:

- gateway image (serves the shell's static assets and routes `/api/<product>/*`)
- self-hosting compose file that pulls each product service image by registry version
