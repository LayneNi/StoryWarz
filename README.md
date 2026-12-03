# StoryWarz

## Run locally

1. Install [Node.js 20 or later](https://nodejs.org/).
2. From the project folder, install dependencies and start the server:

   ```sh
   npm install
   npm start
   ```

3. Open the host screen at <http://localhost:3000/host> and select **Create room**.
4. To join from phones on the same Wi-Fi network, open the phone link shown on
   the host screen, then enter the room code. The host can also join as a player
   from a phone.

To use a different port, set the `PORT` environment variable before running
`npm start`. The server prints the local host and Wi-Fi addresses when it starts.