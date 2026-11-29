import { PgDialect } from 'drizzle-orm/pg-core';
import { AdminAuditListService } from './audit-list.service';
import { ListAuditDto } from './dto/list-audit.dto';

/**
 * P2-417c (run #241): free-text ACTOR search on the audit log. Executes the
 * real AdminAuditListService against a fake DB that captures the drizzle SQL
 * objects, then renders them with PgDialect().sqlToQuery so the pins assert
 * the SQL text + bound params Postgres would actually receive.
 */

type Row = Record<string, unknown>;

const dialect = new PgDialect();
const toSql = (q: unknown) => dialect.sqlToQuery(q as never);

function makeDb(pages: Row[][]) {
  const queries: unknown[] = [];
  let call = 0;
  const db = {
    execute: async (q: unknown) => {
      queries.push(q);
      const page = pages[Math.min(call, pages.length - 1)];
      call += 1;
      return page;
    },
  };
  return { db, queries };
}

const service = (db: unknown) => new AdminAuditListService(db as never);

const row = {
  id: 'log-1',
  admin_id: 'admin-1',
  action: 'venue.hide',
  entity_type: 'venue',
  admin_name: 'Sara HQ',
  total_count: 1,
};

async function renderFirst(dto: Partial<ListAuditDto>) {
  const { db, queries } = makeDb([[row]]);
  await service(db).list({ page: 1, perPage: 50, ...dto } as ListAuditDto);
  return toSql(queries[0]);
}

const ACTOR_CLAUSE =
  /\(u\.full_name ILIKE \$\d+ ESCAPE '\\' OR u\.phone ILIKE \$\d+ ESCAPE '\\'\)/;

describe('AdminAuditListService actor search (P2-417c)', () => {
  it('(a) escapes LIKE wildcards in the actor term and renders the ESCAPE clause', async () => {
    const q = await renderFirst({ actor: '50%_off' });
    expect(q.sql).toMatch(ACTOR_CLAUSE);
    // Both name and phone predicates bind the SAME escaped pattern.
    const escaped = '%50\\%\\_off%';
    expect(q.params.filter((p) => p === escaped)).toHaveLength(2);
    // The raw (unescaped) wildcard term is never bound.
    expect(q.params).not.toContain('%50%_off%');
    // House rule: id columns are varchar(36) — never ::uuid.
    expect(q.sql).not.toContain('::uuid');
  });

  it('(b) no actor param → no actor condition in the SQL', async () => {
    const q = await renderFirst({});
    expect(q.sql).not.toContain('u.full_name ILIKE');
    expect(q.sql).not.toContain('u.phone ILIKE');
    expect(q.sql).not.toMatch(/WHERE/);
  });

  it('(c) actor + action + entityType compose additively in ONE WHERE', async () => {
    const q = await renderFirst({ actor: 'sara', action: 'hide', entityType: 'venue' });
    const whereCount = (q.sql.match(/\bWHERE\b/g) ?? []).length;
    expect(whereCount).toBe(1);
    const where = q.sql.slice(q.sql.indexOf('WHERE'));
    expect(where).toMatch(/a\.entity_type = \$\d+/);
    expect(where).toMatch(/a\.action ILIKE \$\d+ ESCAPE '\\'/);
    expect(where).toMatch(ACTOR_CLAUSE);
    // AND-composed, never OR-short-circuited at the top level: drizzle's
    // and() does not parenthesize raw fragments, so the actor clause's OWN
    // parens are what keep its OR from swallowing the other predicates.
    expect(where).toMatch(
      /a\.entity_type = \$\d+ and a\.action ILIKE \$\d+ ESCAPE '\\' and \(u\.full_name ILIKE/
    );
    expect(q.params).toEqual(expect.arrayContaining(['venue', '%hide%', '%sara%']));
    // Pagination contract intact.
    expect(q.sql).toContain('COUNT(*) OVER()::int AS total_count');
  });

  it('empty-page COUNT fallback carries the users join the actor predicate needs', async () => {
    const { db, queries } = makeDb([[], [{ c: 4 }]]);
    const res = await service(db).list({ actor: 'sara', page: 3, perPage: 50 } as ListAuditDto);
    expect(res.total).toBe(4);
    expect(queries).toHaveLength(2);
    const fallback = toSql(queries[1]);
    expect(fallback.sql).toContain('LEFT JOIN users u ON u.id = a.admin_id');
    expect(fallback.sql).toMatch(ACTOR_CLAUSE);
  });
});
