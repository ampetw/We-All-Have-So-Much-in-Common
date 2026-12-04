module.exports = async function handler(req, res) {
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  const proto = req.headers["x-forwarded-proto"] || "https";
  const origin = `${proto}://${host}`.replace(/\/$/, "");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ origin, local: origin });
};
