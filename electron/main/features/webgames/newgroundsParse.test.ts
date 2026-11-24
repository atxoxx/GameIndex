import { describe, expect, it } from "vitest";
import { cheerioSync } from "../../lib/lazyDeps";
import { parseNewgroundsCards, playUrlFromPage } from "./newgroundsParse";

// The production parser intentionally loads Cheerio on first use. Warm it during
// test collection so the suite's parallel transform load cannot consume this
// pure parser test's 5 s execution budget.
cheerioSync();

const GRID = `
<div class="portalsubmission-cell" data-hub-id="1062195">
  <a href="https://www.newgrounds.com/portal/view/1062195" class="inline-card-portalsubmission" title="Bones &amp; Ghost">
    <img class="card-img" src="https://picon.ngfiles.com/1062000/flash_1062195_card.webp?f1794609860" alt="Bones &amp; Ghost">
    <div class="card-title"><h4>Bones &amp; Ghost</h4><span>By speed8327</span></div>
    <div class="rating"><div class="nohue-ngicon-small-rated-e"></div></div>
    <div class="score-frame"><div class="star-score" title="Score: 3.92/5.00"><span style="width:78%"></span></div></div>
  </a>
</div>
<div class="portalsubmission-cell" data-hub-id="1062547">
  <a href="https://www.newgrounds.com/portal/view/1062547" class="inline-card-portalsubmission" title="My Beautiful Son">
    <img class="card-img" src="https://picon.ngfiles.com/1062000/flash_1062547_card.webp" alt="">
    <div class="card-title"><h4>My Beautiful Son</h4><span>By Sulfur-Cretin</span></div>
    <div class="score-frame"><div class="star-score" title="Score: 3.86/5.00"><span></span></div></div>
  </a>
</div>
`;

describe("parseNewgroundsCards", () => {
  it("reads id, title, author, art and score from the portal grid", () => {
    const games = parseNewgroundsCards(GRID);

    expect(games).toHaveLength(2);
    expect(games[0]).toMatchObject({
      source: "newgrounds",
      id: "1062195",
      title: "Bones & Ghost",
      author: "speed8327",
      rating: 3.92,
      url: "https://www.newgrounds.com/portal/view/1062195",
      coverUrl: "https://picon.ngfiles.com/1062000/flash_1062195_card.webp?f1794609860",
      playable: true,
    });
    expect(games[1]).toMatchObject({ id: "1062547", author: "Sulfur-Cretin", rating: 3.86 });
  });

  it("ignores cards without an id", () => {
    expect(parseNewgroundsCards('<div class="portalsubmission-cell"><h4>x</h4></div>')).toEqual([]);
  });
});

describe("playUrlFromPage", () => {
  it("unescapes the embed iframe written into the page script", () => {
    const html = `<script>var draw = "<iframe mozallowfullscreen=\\"true\\" src=\\"https:\\/\\/uploads.ungrounded.net\\/alternate\\/8279000\\/8279257_alternate_388108_r5.zip\\/?NewgroundsAPI_PublisherID=1&NewgroundsAPI_SessionID=\\" id=\\"game_drop\\"></iframe>";</script>`;

    expect(playUrlFromPage(html)).toBe(
      "https://uploads.ungrounded.net/alternate/8279000/8279257_alternate_388108_r5.zip/?NewgroundsAPI_PublisherID=1&NewgroundsAPI_SessionID=",
    );
  });

  it("falls back to the Ruffle wrapper for Flash games", () => {
    const props = encodeURIComponent(
      JSON.stringify({ swf: "https://uploads.ungrounded.net/123/game.swf", width: 640 }),
    );
    const html = `<iframe src="https://uploads.ungrounded.net/ruffle_wrapper/ruffleembed.html?v=1.2.4&props=${props}"></iframe>`;

    const url = playUrlFromPage(html);
    expect(url).toContain("ruffleembed.html");
    expect(decodeURIComponent(url ?? "")).toContain("game.swf");
  });

  it("returns null when the page has no embed", () => {
    expect(playUrlFromPage("<h1>Unavailable</h1>")).toBeNull();
  });
});
