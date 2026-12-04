module.exports = async function handler(req, res) {
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  const proto = req.headers["x-forwarded-proto"] || "https";
  const origin = `${proto}://${host}`.replace(/\/$/, "");
  const github = Boolean(
    (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) &&
      (process.env.GITHUB_REPO_OWNER || process.env.VERCEL_GIT_REPO_OWNER) &&
      (process.env.GITHUB_REPO_NAME || process.env.VERCEL_GIT_REPO_SLUG)
  );
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    origin,
    local: origin,
    storage: Boolean(process.env.BLOB_READ_WRITE_TOKEN) || github,
  });
};
