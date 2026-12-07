const KEPT = "lists";

function listSource(link, config) {
  const url = new URL(link);
  const path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const segment = (index) => encodeURIComponent(path[index] ?? "");
  const host = url.hostname.replace(/^www\./, "");
  if (host === "trakt.tv" || host === "app.trakt.tv") {
    if (!config.trakt_id) throw new Error("Set Trakt app client ID first");
    let tail;
    if (path[0] === "lists" && /^\d+$/.test(path[1] ?? "")) tail = `lists/${segment(1)}/items`;
    if (path[0] === "users" && path[1]) {
      if (path[2] === "lists" && path[3]) tail = `users/${segment(1)}/lists/${segment(3)}/items`;
      if (path[2] === "watchlist") tail = `users/${segment(1)}/watchlist`;
    }
    if (!tail) throw new Error("Use a Trakt list ID, user list or watchlist link");
    const headers = { "trakt-api-key": config.trakt_id, "trakt-api-version": "2" };
    if (config.trakt_token) headers.Authorization = `Bearer ${config.trakt_token}`;
    return { base: `https://api.trakt.tv/${tail}`, headers, host, service: "Trakt", perPage: 100 };
  }
  if (host === "mdblist.com" && path[0] === "lists" && path[1] && path[2]) {
    if (!config.mdblist_key) throw new Error("Set MDBList API key first");
    return { base: `https://api.mdblist.com/lists/${segment(1)}/${segment(2)}/items`, query: { apikey: config.mdblist_key }, host, service: "MDBList", perPage: 100 };
  }
  if (host === "simkl.com" && ((path[0] === "lists" && /^\d+$/.test(path[1] ?? "")) ||
    (path[1] === "list" && /^\d+$/.test(path[2] ?? "")))) {
    if (!config.simkl_id || !config.simkl_token) throw new Error("Set Simkl app client ID and PRO or VIP access token first");
    const query = { client_id: config.simkl_id, "app-name": "rex-watchlists", "app-version": "1.0.0", metadata: "full" };
    const headers = { Authorization: `Bearer ${config.simkl_token}`, "User-Agent": "rex-watchlists/1.0.0" };
    return { base: `https://api.simkl.com/lists/${path[1] === "list" ? segment(2) : segment(1)}`, headers, query, host, service: "Simkl", perPage: 50 };
  }
  throw new Error("Use a Trakt, MDBList or Simkl custom-list link");
}

function itemOf(row) {
  const entry = row.movie ?? row.show ?? row.anime ?? row;
  const type = row.type ?? row.mediatype ?? row.media_type ?? entry.type;
  const kind = row.movie || ["movie", "movies"].includes(type) ? "movie" :
    row.show || row.anime || ["show", "tv", "series", "anime"].includes(type) ? "show" : null;
  const ids = {};
  const imdb = entry.ids?.imdb ?? entry.imdb_id ?? entry.imdbid ?? entry.imdb;
  if (/^tt\d+$/.test(imdb ?? "")) ids.imdb = imdb;
  for (const field of ["tmdb", "tvdb"]) {
    const id = entry.ids?.[field] ?? entry[`${field}_id`] ?? entry[`${field}id`] ?? entry[field];
    if (/^[1-9]\d*$/.test(id ?? "")) ids[field] = String(id);
  }
  return kind && Object.keys(ids).length ? { kind, ids } : null;
}

function entries(answer) {
  if (Array.isArray(answer)) return answer;
  if (Array.isArray(answer?.items)) return answer.items;
  if (Array.isArray(answer?.movies) && Array.isArray(answer?.shows)) {
    return [...answer.movies.map((entry) => ({ ...entry, type: "movie" })), ...answer.shows.map((entry) => ({ ...entry, type: "show" }))]
      .sort((a, b) => (a.rank ?? a.position ?? Infinity) - (b.rank ?? b.position ?? Infinity));
  }
  throw new Error("The list provider returned an unsupported list response");
}

// Why a list service said no, in the words of the setting to fix.
function refusal(source, status) {
  const { service } = source;
  if (service === "Trakt" && status === 403) return "Trakt refused the app client ID (HTTP 403): check Trakt app client ID";
  if (service === "Trakt" && status === 401) return "Trakt needs an access token for this list (HTTP 401): set Trakt access token for private lists";
  if (service === "MDBList" && (status === 401 || status === 403)) return `MDBList refused the API key (HTTP ${status}): check MDBList API key`;
  if (service === "Simkl" && (status === 401 || status === 403)) return `Simkl refused the client ID or access token (HTTP ${status})`;
  if (status === 404) return `${service} has no such list (HTTP 404)`;
  return `${service} answered HTTP ${status}`;
}

async function follow(source, limit) {
  const items = [];
  let page = 1;
  let cursor;
  while (items.length < limit) {
    const query = new URLSearchParams({ ...source.query, limit: source.perPage });
    if (source.host === "mdblist.com") {
      if (cursor) query.set("cursor", cursor);
    } else query.set("page", page);
    const response = await fetch(`${source.base}?${query}`, { headers: source.headers });
    if (!response.ok) throw new Error(refusal(source, response.status));
    const answer = await response.json();
    if (answer?.error === "premium_only") throw new Error("This Simkl list requires a PRO or VIP account");
    const rows = entries(answer);
    items.push(...rows.map(itemOf).filter(Boolean));
    if (!rows.length) break;
    if (source.host === "mdblist.com") {
      const next = response.headers["x-pagination-next-cursor"] ?? answer.next_cursor ?? answer.pagination?.next_cursor;
      if (!next || next === cursor) break;
      cursor = next;
    } else {
      const pages = Number(response.headers["x-pagination-page-count"] ?? answer.pagination?.total_pages);
      if (Number.isFinite(pages) ? page >= pages : rows.length < source.perPage) break;
    }
    if (page++ >= 20) break;
  }
  return items.slice(0, limit);
}

// Whether rex-addons is `version` or newer ("0.12.0" against "0.12").
function hostAtLeast(host, version) {
  const have = String(host ?? "0").split(".").map(Number);
  const need = version.split(".").map(Number);
  for (let i = 0; i < need.length; i += 1) {
    if ((have[i] || 0) !== need[i]) return (have[i] || 0) > need[i];
  }
  return true;
}

export default {
  async collections({ config, host }) {
    if (!Number.isInteger(config.limit) || config.limit < 1 || config.limit > 500) throw new Error("Titles per collection must be between 1 and 500");
    const result = [];
    // Each list's members at its last sync that read it: a list that can't be read keeps them, so
    // one broken list neither empties its collection nor stops the others from updating.
    const kept = storage.get(KEPT) ?? {};
    const keep = {};
    const failed = [];
    const unread = [];
    const warnings = [];
    for (const entry of config.lists) {
      const [title, link] = entry.split("|").map((part) => part.trim());
      if (!title || !link) throw new Error(`Enter a collection name followed by | and its list URL: ${entry}`);
      const key = `${title}|${link}`;
      try {
        keep[key] = await follow(listSource(link, config), config.limit);
      } catch (error) {
        failed.push(`${title}: ${error.message}`);
        // Never read before: leaving it out would empty its collection in rex, so the sync fails
        // instead, as one list failing did before, and rex keeps every collection as it is.
        if (!kept[key]) {
          unread.push(title);
          continue;
        }
        keep[key] = kept[key];
        const warning = `${title}: ${error.message}; it keeps its ${kept[key].length} titles from the last sync`;
        console.warn(warning);
        warnings.push(warning);
      }
      result.push({ title, items: keep[key] });
    }
    if (unread.length) throw new Error(failed.join("; "));
    storage.set(KEPT, keep);
    // rex-addons 0.12 shows the warnings in the app and syncs again in an hour; an older one
    // takes a list only, and the warnings stay in its log.
    if (warnings.length && hostAtLeast(host, "0.12")) return { collections: result, warnings, sync_again_in: 3600 };
    return result;
  },
};
