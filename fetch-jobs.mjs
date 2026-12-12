import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const OUTPUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "jobs.json");
const TOKEN  = process.env.APIFY_TOKEN;
const log = m => console.log(`[${new Date().toISOString()}] ${m}`);

// One entry per Apify actor run. Platform names appear on the job cards.
const SOURCES = [
  {
    label: "Naukri", region: "India",
    actor: "blackfalcondata~naukri-jobs-feed",
    input: {
      searchQueries: ["product designer", "ui ux designer"],
      experienceMin: 0, experienceMax: 3,
      freshness: 7, sortBy: "date", maxResults: 25,
    },
  },
  {
    label: "Wellfound", region: "Global",
    actor: "orgupdate~wellfound-jobs-scraper",
    input: { countryName: "Remote", locationName: "Remote", includeKeyword: "designer", pagesToFetch: 1, jobType: "FULLTIME", datePosted: "week" },
  },
  {
    label: "Y Combinator", region: "Global",
    actor: "parsebird~yc-jobs-scraper",
    input: { searchQuery: "product designer", roleFilter: "designer", maxResults: 25 },
  },
  {
    label: "X Jobs", region: "Global",
    actor: "powerai~twitter-jobs-search-scraper",
    input: { keyword: "product designer", maxResults: 20 },
  },
  {
    label: "X Jobs", region: "Global",
    actor: "powerai~twitter-jobs-search-scraper",
    input: { keyword: "ui ux designer", maxResults: 20 },
  },
];

function timeAgo(d) {
  if (!d) return "Recently";
  const h = Math.floor((Date.now() - new Date(d).getTime()) / 3600000);
  if (isNaN(h)) return "Recently";
  if (h < 1) return "Just now";
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const guessRole = t =>
  (t||"").toLowerCase().includes("product designer") ? "Product Designer" : "UI/UX Designer";

// Keep only roles suited to 0-3 years of experience
const MAX_YOE = 3;
const SENIOR_TITLE = /\b(senior|sr\.?|lead|principal|staff|head of|director|vp|vice president|architect)\b/i;

// Keep only real UI/UX and product design roles. Naukri's "product design" search
// also returns CAD, hardware and toy roles, and visual or graphic roles are out of scope.
const DESIGN_TITLE = /\b(ui|ux|ui\/ux|product designer|interaction designer|experience designer|design generalist|founding designer)\b/i;
const NOT_DESIGN = /\b(engineer|engineering|cad|creo|solidworks|mechanical|industrial|physical|automotive|toy|plush|fashion|interior|textile|jewel\w*|lighting|visual|graphic|intern|internship|trainee)\b/i;

export const isDesignRole = title => DESIGN_TITLE.test(title || "") && !NOT_DESIGN.test(title || "");

function fitsExperience(job) {
  if (SENIOR_TITLE.test(job.title)) return false;
  const exp = (job.experience || "").toLowerCase();
  if (/\b(senior|lead|principal|staff|director|expert)\b/.test(exp)) return false;
  const m = exp.match(/(\d+)\s*(?:-|to|\+)?/);
  if (m && parseInt(m[1], 10) > MAX_YOE) return false;
  return true; // unknown experience stays in
}


// ---- Free sources: plain fetch, no Apify token, safe to run every few hours ----
const UA = { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36" };
const FREE_PLATFORMS = ["LinkedIn", "RemoteOK"];
const unescapeHtml = t => (t || "").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

// LinkedIn's public guest search returns a list of <li> job cards as HTML.
export function parseLinkedInCards(html) {
  return (html || "").split(/<li[\s>]/).slice(1).map(card => {
    const pick = re => unescapeHtml((card.match(re) || [])[1]);
    const id = pick(/urn:li:jobPosting:(\d+)/);
    return id && {
      title: pick(/base-search-card__title[^>]*>([^<]+)</),
      company: pick(/base-search-card__subtitle[^>]*>\s*(?:<a[^>]*>)?([^<]+)</),
      location: pick(/job-search-card__location[^>]*>([^<]+)</),
      postedAt: pick(/datetime="([^"]+)"/),
      url: `https://www.linkedin.com/jobs/view/${id}`,
    };
  }).filter(Boolean);
}

async function fetchLinkedIn() {
  const out = [];
  const searches = [
    ["product designer", "location=India"], ["ui ux designer", "location=India"],
    ["product designer", "location=Worldwide&f_WT=2"], ["ui ux designer", "location=Worldwide&f_WT=2"],
  ];
  for (const [kw, where] of searches) {
    for (const start of [0, 25]) {
      // f_TPR=r259200 is the last 3 days. ponytail: 2 pages per search; LinkedIn throttles after about 60 guest calls
      const res = await fetch(`https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(kw)}&${where}&f_TPR=r259200&sortBy=DD&start=${start}`, { headers: UA });
      if (!res.ok) { log(`  LinkedIn ${kw} ${where} start ${start}: HTTP ${res.status}`); break; }
      const cards = parseLinkedInCards(await res.text());
      out.push(...cards.map(c => ({ ...c, experience: "See listing" })));
      if (cards.length < 10) break;
      await new Promise(r => setTimeout(r, 1500));
    }
  }
  return out;
}

async function fetchRemoteOK() {
  const res = await fetch("https://remoteok.com/api?tag=design", { headers: UA });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).filter(j => j.position).map(j => ({
    title: j.position, company: j.company, location: j.location || "Remote", url: j.url,
    postedAt: j.date, tags: j.tags, description: j.description, experience: "See listing",
    salary: j.salary_min ? `USD ${j.salary_min}-${j.salary_max}` : undefined,
  }));
}

const FREE_SOURCES = [
  { label: "LinkedIn", region: "India and remote", run: fetchLinkedIn },
  { label: "RemoteOK", region: "Global", run: fetchRemoteOK },
];

async function startRun(actor, input) {
  const res = await fetch(
    `https://api.apify.com/v2/acts/${actor}/runs?token=${TOKEN}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }
  );
  if (!res.ok) throw new Error(`start ${res.status}: ${(await res.text()).slice(0,100)}`);
  const { data } = await res.json();
  return { runId: data.id, datasetId: data.defaultDatasetId };
}

async function pollRun(runId) {
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const res = await fetch(`https://api.apify.com/v2/actor-runs/${runId}?token=${TOKEN}`);
    if (!res.ok) continue;
    const { data } = await res.json();
    log(`  poll ${i+1}: ${data.status}`);
    if (data.status === "SUCCEEDED") return true;
    if (["FAILED","ABORTED","TIMED-OUT"].includes(data.status)) throw new Error(data.status);
  }
  throw new Error("poll timeout");
}

async function getItems(datasetId) {
  const res = await fetch(`https://api.apify.com/v2/datasets/${datasetId}/items?token=${TOKEN}&clean=true`);
  if (!res.ok) throw new Error(`dataset ${res.status}`);
  return res.json();
}

function normalize(raw, region, platformOverride) {
  const title    = raw.title || raw.jobTitle || raw.position || raw.role || raw.name || "Untitled";
  const company  = raw.company || raw.companyName || raw.company_name || raw.startup || "See listing";
  const location = raw.location || raw.jobLocation || raw.locationName || raw.placeholders?.location || region;
  const url      = raw.url || raw.jobUrl || raw.link || raw.applyUrl || raw.job_url || raw.jdLink || raw.jdURL || raw.jobLink || raw.applyLink || raw.staticUrl || "";
  const platform = platformOverride || raw.platform || raw.source || raw.jobBoard || "Other";
  const posted   = raw.postedAt || raw.posted_at || raw.datePosted || raw.publishedAt || raw.createdDate;
  let salary = "Not Disclosed";
  if (raw.salary) salary = typeof raw.salary === "string" ? raw.salary : `${raw.salary.currency||""} ${raw.salary.minValue||""}-${raw.salary.maxValue||""}`.trim();
  else if (raw.salaryText) salary = raw.salaryText;
  // ponytail: some actors (Naukri) send no link; fall back to a search for the exact listing until the actor's URL field is known
  const link = url || `https://www.google.com/search?q=${encodeURIComponent(`${title} ${company} ${platform}`)}`;
  return {
    id: `${platform}_${Buffer.from(url||title+company).toString("base64").slice(0,12)}`,
    title, company, location, region, platform,
    postedTime: timeAgo(posted),
    postedAt: posted && !isNaN(new Date(posted)) ? new Date(posted).toISOString() : null,
    experience: raw.seniority || raw.experience || raw.experienceText || "0-3 years",
    salary, url: link,
    description: (raw.description || raw.summary || raw.jobDescription || "").replace(/<[^>]*>/g,"").slice(0,240),
    tags: (raw.skills || raw.tags || raw.keySkills || []).slice(0,5),
    role: raw.role || guessRole(title),
  };
}

async function main() {
  const freeOnly = process.argv.includes("--free");
  if (!freeOnly && !TOKEN) throw new Error("APIFY_TOKEN env var not set");
  log(freeOnly ? "Starting free sources only..." : "Starting poll-based fetch...");
  const all = [], seen = new Set();
  const add = (raw, region, label) => {
    const job = normalize(raw, region, label);
    if (!job.url || !isDesignRole(job.title) || !fitsExperience(job)) return 0;
    const key = job.url || job.title + job.company;
    if (seen.has(key)) return 0;
    seen.add(key); all.push(job); return 1;
  };

  if (freeOnly) {
    // keep what the last full run found from the paid sources
    const prev = JSON.parse(await fs.readFile(OUTPUT, "utf8").catch(() => '{"jobs":[]}'));
    for (const job of prev.jobs || []) if (!FREE_PLATFORMS.includes(job.platform)) { seen.add(job.url); all.push(job); }
  }

  for (const { label, region, actor, input } of freeOnly ? [] : SOURCES) {
    try {
      log(`Starting source: ${label}`);
      const { runId, datasetId } = await startRun(actor, input);
      await pollRun(runId);
      const items = await getItems(datasetId);
      let added = 0;
      for (const raw of items) added += add(raw, region, label);
      log(`Done: ${label} => ${added} jobs`);
    } catch (e) {
      log(`Error: ${label} => ${e.message}`);
    }
  }

  for (const { label, region, run } of FREE_SOURCES) {
    try {
      let added = 0;
      for (const raw of await run()) added += add(raw, region, label);
      log(`Done: ${label} => ${added} jobs`);
    } catch (e) {
      log(`Error: ${label} => ${e.message}`);
    }
  }

  if (all.length === 0) {
    log("WARNING: Zero jobs from all sources. Keeping existing jobs.json untouched.");
    return;
  }

  await fs.writeFile(OUTPUT, JSON.stringify({
    fetchedAt: new Date().toISOString(),
    count: all.length,
    jobs: all,
  }, null, 2));

  log(`Saved ${all.length} total jobs.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch(e => { log(`FATAL: ${e.message}`); process.exit(1); });
