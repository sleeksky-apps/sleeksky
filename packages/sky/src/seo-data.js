// Which SEO data (DataForSEO) calls go through: the same rules as the platform (sky-controller src/seo-data.ts).

/** Plain path segments only, so an encoded or dotted path can't reach a closed endpoint by another spelling. */
const PATH = /^[a-z0-9_]+(\/[a-z0-9_-]+)+$/i;
/** Closed: on the platform every app shares one provider account, and these answer for all of it. */
const ACCOUNT_WIDE = /^appendix\/|(^|\/)(tasks_ready|tasks_fixed|id_list|errors)(\/|$)/i;
export const seoDataAllowed = (method, path) => (method === "POST" || method === "GET") && PATH.test(path) && !ACCOUNT_WIDE.test(path);

/** What usage is grouped by: the endpoint's name, without "live" or a task's id. */
export const seoDataModel = (path) => "seo-data/" + path.replace(/\/live.*$/, "").replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}(?=\/|$)/gi, "").split("/").pop();
