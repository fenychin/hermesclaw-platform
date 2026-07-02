const { Client } = require('pg');
const client = new Client({ connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw' });
client.connect()
  .then(async () => {
    const resUsers = await client.query("SELECT COUNT(*) FROM \x22User\x22");
    const resWorkspaces = await client.query("SELECT COUNT(*) FROM \x22Workspace\x22");
    console.log({
      users: resUsers.rows[0].count,
      workspaces: resWorkspaces.rows[0].count
    });
    client.end();
  })
  .catch(err => {
    console.error(err);
    process.exit(1);
  });
