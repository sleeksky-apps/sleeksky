// The account's team vs the app's own users (the platform's docs/sky-users.md §8 and docs/app-auth.md).
//
// The platform owns the team: it tells the app, at sign-in and over POST /_sky/users, whether a person is on the
// account's team and with access to this app:
//   team: null                                                       the app's own user (customer, player, guest…)
//   team: { account_role: "owner"|"admin"|"member", access, initial_role }
// The app owns roles. The platform's role is only where a team member starts (initial_role, or the app's mapping from
// account_role); roles that came from the team are dropped when the person leaves the team or loses access.
// These helpers keep those rules in one place, whatever table the app keeps its users in:
//   roles: { list: [{ id, name, description, top? }], fromPlatform?(team) => role id }

const ACCOUNT_ROLES = ["owner", "admin", "member"];

/** Checks a `team` value from the platform: the cleaned team, null (not on the team), or a string saying what's wrong. */
export function teamValue(t) {
  if (t == null) return null;
  if (typeof t !== "object") return "team must be an object or null";
  if (!ACCOUNT_ROLES.includes(t.account_role)) return `team.account_role must be one of ${ACCOUNT_ROLES.join(", ")}`;
  if (typeof t.access !== "boolean") return "team.access must be true or false";
  if (t.initial_role != null && (typeof t.initial_role !== "string" || t.initial_role.length > 40)) return "team.initial_role must be a role id";
  return { account_role: t.account_role, access: t.access, initial_role: t.initial_role ?? null };
}

/** The role list as GET /_sky/roles answers it ({ team_roles }), checked: ids unique, at most one top. */
export function rolesAnswer(roles) {
  const list = Array.isArray(roles?.list) ? roles.list : [];
  const seen = new Set();
  let top = false;
  const team_roles = [];
  for (const r of list) {
    if (!r || typeof r.id !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    const isTop = r.top === true && !top;
    if (isTop) top = true;
    team_roles.push({ id: r.id, name: String(r.name || r.id).slice(0, 60), description: String(r.description || "").slice(0, 200), ...(isTop ? { top: true } : {}) });
  }
  return { team_roles };
}

const topRole = (list) => (list.find((r) => r.top) || list[0])?.id ?? null;

/**
 * The role a team member starts with: initial_role if the app has it, else roles.fromPlatform(team), else the default
 * mapping (owner and admin → the top role, member → the first role that isn't top). null: the app has no roles listed.
 */
export function startingRole(roles, team) {
  const list = rolesAnswer(roles).team_roles;
  const has = (id) => list.some((r) => r.id === id);
  if (!team) return null;
  if (team.initial_role && has(team.initial_role)) return team.initial_role;
  const mapped = typeof roles?.fromPlatform === "function" ? roles.fromPlatform(team) : undefined;
  if (mapped && has(mapped)) return mapped;
  if (team.account_role === "owner" || team.account_role === "admin") return topRole(list);
  return (list.find((r) => !r.top) || list[0])?.id ?? null;
}

/**
 * What the app should store after the platform says `team` about a person it may already have.
 *   current: { role, from_team } as the app has them, or null (not created yet)
 * Returns { role, from_team, changed }:
 *   - on the team with access, new person: the starting role, from_team true
 *   - on the team with access, owner or admin: never below the top role (someone can always get in to fix the app)
 *   - on the team with access, already there: kept (the app owns the role after the start)
 *   - not on the team (or no access) and the role came from the team: role null (the app's default for its own
 *     users, or refuse them in a team-only app), from_team false
 *   - otherwise: kept
 */
export function applyTeam(roles, current, team) {
  const keep = { role: current?.role ?? null, from_team: !!current?.from_team, changed: false };
  if (team?.access) {
    if (!current) return { role: startingRole(roles, team), from_team: true, changed: true };
    const top = topRole(rolesAnswer(roles).team_roles);
    if ((team.account_role === "owner" || team.account_role === "admin") && top && current.role !== top) return { role: top, from_team: true, changed: true };
    return keep;
  }
  if (current?.from_team) return { role: null, from_team: false, changed: true };
  return keep;
}

/** Whether `actor` may set `target`'s role to `role` by the team rules: never below top for an owner/admin with access. */
export function mayChangeRole(roles, targetTeam, role) {
  const top = topRole(rolesAnswer(roles).team_roles);
  if (targetTeam?.access && (targetTeam.account_role === "owner" || targetTeam.account_role === "admin") && top && role !== top)
    return { ok: false, error: "Owners and admins of the account keep the top role while they have this app." };
  return { ok: true };
}
