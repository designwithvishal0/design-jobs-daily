// Smallest check that fails if the LinkedIn card parser or the filters break: node check-parser.mjs
import assert from "assert";
import { parseLinkedInCards, isDesignRole } from "./fetch-jobs.mjs";
const html = `<li><div class="base-card" data-entity-urn="urn:li:jobPosting:4494047974">
<h3 class="base-search-card__title"> Product Designer &amp; Researcher </h3>
<h4 class="base-search-card__subtitle"><a class="hidden-nested-link" href="x"> Acme </a></h4>
<span class="job-search-card__location"> Gurugram, Haryana, India </span>
<time class="job-search-card__listdate--new" datetime="2026-12-05">1 day ago</time></div></li>
<li><div>no job here</div></li>`;
const cards = parseLinkedInCards(html);
assert.equal(cards.length, 1);
assert.deepEqual(cards[0], { title: "Product Designer & Researcher", company: "Acme", location: "Gurugram, Haryana, India", postedAt: "2026-12-05", url: "https://www.linkedin.com/jobs/view/4494047974" });
assert.ok(isDesignRole("UI/UX Designer") && !isDesignRole("Graphic Designer"));
console.log("ok");
