import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { users } from '#lib/db/schema';
import { and, ne, sql } from 'drizzle-orm';
import { escapeLike } from '#lib/server/sqlLike';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;

	const query = (event.url.searchParams.get('q') ?? '').trim();
	if (query.length < 2 || query.length > 80) return Response.json({ users: [] });

	// The users table belongs to this Groly installation; never expose emails or other account data.
	const matches = db.select({ id: users.id, username: users.username })
		.from(users)
		.where(and(
			ne(users.id, user!.id),
			// % and _ are LIKE wildcards: escape them so "%%" finds a literal "%%", not everyone.
			sql`lower(${users.username}) like ${'%' + escapeLike(query.toLocaleLowerCase()) + '%'} escape '\\'`
		))
		.orderBy(users.username)
		.limit(10)
		.all();

	return Response.json({ users: matches });
};
