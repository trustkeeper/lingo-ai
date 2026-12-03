exports.handler = async () => {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    return {
      statusCode: 500,
      body: JSON.stringify({
        configured: false,
        error: "Supabase environment variables are missing"
      })
    };
  }

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      configured: true,
      supabaseUrl: url,
      supabaseAnonKey: anonKey
    })
  };
};
