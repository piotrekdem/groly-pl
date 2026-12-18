// Who may see whose shopping data in a request. Every query is limited to the
// consenting owners computed here.
import { db } from '#lib/db';
import { listMembers, lists, users } from '#lib/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { readShoppingSharing, sharingAllows, sharingAllowsProductName, type ShoppingSharingCategory } from '#lib/shoppingSharing';
import type { ShoppingSharingConsent } from '#lib/userSettingsTypes';
import type { ShoppingErrorCode } from '#lib/shoppingErrors';

export type SharingAccess = {
	/**
	 * Other users (never the requester) the requester shares a shopping list with:
	 * the named list when `listId` is given, otherwise every shopping list where the
	 * requester is the owner or an accepted member. Pending invitations never count.
	 */
	participantIds: Set<string>;
	usernameById: Map<string, string>;
	consentById: Map<string, ShoppingSharingConsent>;
	/** Owners (other than the requester) who share `category` with the requester. */
	owners(category: ShoppingSharingCategory): string[];
	allows(ownerId: string, category: ShoppingSharingCategory): boolean;
	allowsProductName(ownerId: string): boolean;
};

export function loadSharingAccess(userId: string, listId: string): { ok: true; access: SharingAccess } | { ok: false; code: ShoppingErrorCode; status: number } {
	const participantIds = new Set<string>();
	if (listId) {
		const list = db.select({ id: lists.id, ownerId: lists.ownerId, kind: lists.kind }).from(lists).where(eq(lists.id, listId)).get();
		if (!list || list.kind !== 'shopping') return { ok: false, code: 'list_not_found', status: 404 };
		const membership = db.select({ userId: listMembers.userId }).from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.userId, userId), eq(listMembers.status, 'accepted'))).get();
		if (list.ownerId !== userId && !membership) return { ok: false, code: 'forbidden', status: 403 };
		participantIds.add(list.ownerId);
		for (const member of db.select({ userId: listMembers.userId }).from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.status, 'accepted'))).all()) participantIds.add(member.userId);
	} else {
		const listIds = new Set(db.select({ id: lists.id }).from(lists)
			.where(and(eq(lists.ownerId, userId), eq(lists.kind, 'shopping'))).all().map(list => list.id));
		for (const shared of db.select({ id: lists.id }).from(listMembers)
			.innerJoin(lists, eq(lists.id, listMembers.listId))
			.where(and(eq(listMembers.userId, userId), eq(listMembers.status, 'accepted'), eq(lists.kind, 'shopping'))).all()) listIds.add(shared.id);
		if (listIds.size) {
			const ids = [...listIds];
			for (const list of db.select({ ownerId: lists.ownerId }).from(lists).where(inArray(lists.id, ids)).all()) participantIds.add(list.ownerId);
			for (const member of db.select({ userId: listMembers.userId }).from(listMembers)
				.where(and(inArray(listMembers.listId, ids), eq(listMembers.status, 'accepted'))).all()) participantIds.add(member.userId);
		}
	}
	participantIds.delete(userId);
	// "Global" means every account of this Groly installation, never the public internet.
	const accounts = db.select({ id: users.id, username: users.username, settings: users.settings }).from(users).all()
		.filter(account => account.id !== userId);
	const usernameById = new Map(accounts.map(account => [account.id, account.username]));
	const consentById = new Map(accounts.map(account => [account.id, readShoppingSharing(account.settings)]));
	const allows = (ownerId: string, category: ShoppingSharingCategory) =>
		consentById.has(ownerId) && sharingAllows(consentById.get(ownerId)!, category, participantIds.has(ownerId));
	return {
		ok: true,
		access: {
			participantIds, usernameById, consentById,
			owners: category => accounts.filter(account => allows(account.id, category)).map(account => account.id),
			allows,
			allowsProductName: ownerId => consentById.has(ownerId) && sharingAllowsProductName(consentById.get(ownerId)!, participantIds.has(ownerId))
		}
	};
}
