/**
 * The shape of an input, checked before any rule: `execute`, `validateInput`, `planAction` and `describeInput` take
 * inputs from outside the engine (the LAN room forwards a client's JSON as it arrives), so a field of the wrong type
 * must be refused as an illegal input, never reach the rules as a TypeError or be read as something else.
 *
 * Only the TYPE of each known field is checked (strings, booleans, integer squares, the fixed value lists); whether
 * the player, square or Action is allowed stays with the rules. Unknown extra fields are ignored, as before, so saved
 * inputs keep loading. Every refusal here is of an input the engine could not have executed as written: the
 * input kinds it never handled, `path` steps whose kind is not a move kind (they were always refused as a failed
 * Jump), and wrongly-typed fields that used to throw or be coerced.
 */

const PLAYER_KINDS = ['playerAction', 'activateSquig', 'endActivation', 'forgo', 'endTurn', 'wizard'];
const MATCH_KINDS = ['pregame', 'setupTeam', 'kickoff', 'solidDefence', 'quickSnap', 'endCharge', 'nextDrive', 'concedeWithoutPenalty', 'mvp', 'swarming', 'dwarfenWisdom', 'weatherMage', 'throwARock', 'coachChange'];
const ACTIONS = ['move', 'blitz', 'block', 'pass', 'handoff', 'secure', 'foul', 'ttm', 'special'];
const SPECIALS = ['projectileVomit', 'stab', 'chainsaw', 'breatheFire', 'hypnoticGaze', 'monstrousMouth', 'bombardier', 'punt', 'kickTeamMate', 'ballAndChain'];
const MOVE_KINDS = ['step', 'jump', 'leap', 'pogo'];
const FACINGS = ['x-', 'x+', 'y-', 'y+'];
const DESPERATE = ['razzleDazzle', 'grudgeMatch', 'setPiece'];
const SPELLS = ['fireball', 'zap', 'none'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCoord = (v: unknown): boolean => isObj(v) && Number.isInteger(v.x) && Number.isInteger(v.y);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** Why this value is not an input the engine can read, or null when its shape is fine. */
export function inputShapeReason(input: unknown): string | null {
  if (!isObj(input)) return 'An input must be an object.';
  const kind = own(input, 'kind');
  if (typeof kind !== 'string' || (!PLAYER_KINDS.includes(kind) && !MATCH_KINDS.includes(kind))) return `Unknown input kind ${JSON.stringify(kind)?.slice(0, 40) ?? String(kind)}.`;
  const bad = (field: string, what: string) => `Malformed input: ${field} must be ${what}.`;
  const opt = (field: string, ok: (v: unknown) => boolean, what: string): string | null => {
    const v = own(input, field);
    return v === undefined || ok(v) ? null : bad(field, what);
  };
  const req = (field: string, ok: (v: unknown) => boolean, what: string): string | null => (ok(own(input, field)) ? null : bad(field, what));
  const str = (v: unknown) => typeof v === 'string';
  const bool = (v: unknown) => typeof v === 'boolean';
  const oneOf = (list: string[]) => (v: unknown) => typeof v === 'string' && list.includes(v);
  const team = oneOf(['A', 'B']);
  const squares = (nullable: boolean) => (v: unknown) => isObj(v) && Object.values(v).every((c) => (nullable && c === null) || isCoord(c));
  const first = (...rs: (string | null)[]) => rs.find((r) => r !== null) ?? null;
  switch (kind) {
    case 'playerAction': {
      const path = own(input, 'path');
      if (!Array.isArray(path)) return bad('path', 'a list of steps');
      for (const st of path) if (!isObj(st) || !isCoord(own(st, 'to')) || !oneOf(MOVE_KINDS)(own(st, 'kind'))) return bad('path', 'a list of steps, each with an integer square "to" and a move kind (step, jump, leap, pogo)');
      return first(
        req('playerId', str, 'a player id'),
        req('action', oneOf(ACTIONS), `one of ${ACTIONS.join(', ')}`),
        ...['blitzTarget', 'blockTarget', 'blockTarget2', 'handoffTarget', 'thrownPlayerId', 'specialTarget', 'vomitTarget', 'foulTarget', 'starTarget'].map((f) => opt(f, str, 'a player id')),
        ...['passTarget', 'throwTarget', 'bombTarget'].map((f) => opt(f, isCoord, 'a square with integer x and y')),
        ...['hailMary', 'jumpUpBlock', 'useChainsaw', 'leaveBall', 'starRule'].map((f) => opt(f, bool, 'true or false')),
        opt('special', oneOf(SPECIALS), 'a Special Action'),
        opt('desperate', oneOf(DESPERATE), 'a Desperate Measure'),
        opt('facing', oneOf(FACINGS), 'x-, x+, y- or y+'),
      );
    }
    case 'activateSquig':
    case 'forgo':
      return req('playerId', str, 'a player id');
    case 'wizard':
      return first(req('team', team, 'A or B'), req('spell', oneOf(SPELLS), 'fireball, zap or none'), opt('square', isCoord, 'a square with integer x and y'), opt('target', str, 'a player id'));
    case 'setupTeam':
      return first(req('team', team, 'A or B'), req('positions', squares(true), 'player ids mapped to squares or null'));
    case 'kickoff':
      return first(req('kicker', str, 'a player id'), req('target', isCoord, 'a square with integer x and y'), opt('useKick', bool, 'true or false'));
    case 'solidDefence':
      return req('positions', squares(true), 'player ids mapped to squares or null');
    case 'quickSnap':
      return req('moves', squares(false), 'player ids mapped to squares');
    case 'swarming':
    case 'dwarfenWisdom':
      return req('positions', squares(false), 'player ids mapped to squares');
    case 'weatherMage':
      return first(req('team', team, 'A or B'), req('modifier', Number.isInteger, 'an integer'));
    case 'throwARock':
    case 'concedeWithoutPenalty':
      return req('team', team, 'A or B');
    case 'mvp':
      return first(req('team', team, 'A or B'), req('nominees', (v) => Array.isArray(v) && v.every(str), 'a list of player ids'));
    case 'coachChange':
      return first(req('team', team, 'A or B'), req('coach', (v) => v === null || isObj(v), 'a coach or null'));
    default:
      return null; // endActivation, endTurn, pregame, endCharge, nextDrive: no fields
  }
}

