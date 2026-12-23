import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { ARCHIVE_FTS_SQL } from '../lib/archiveSchema.js';
import { getChatMessages, getChats, getMediaItems, getPeople, searchMessages } from '../routes/data.js';
import { createIndexedTestDb, createTestDb } from './testDb.js';

let db: Database.Database | null = null;

afterEach(() => {
  db?.close();
  db = null;
});

describe('data queries', () => {
  it('lists people with message and media counts', () => {
    db = createTestDb();

    const people = getPeople({ limit: '5' }, db);

    expect(people.data[0]).toMatchObject({
      jid: 'alice@s.whatsapp.net',
      name: 'Alice',
      messageCount: 3,
      mediaCount: 1,
      sentByMe: 2,
      sentByThem: 1,
    });
    expect(people.pagination.total).toBeGreaterThanOrEqual(4);
  });

  it('lists chats and paginates chat messages', () => {
    db = createTestDb();
    db.prepare('INSERT INTO chats (jid, kind, name, last_message_at) VALUES (?, ?, ?, ?)').run('0@status', 'status', 'WhatsApp Status', 1_700_500_000);

    const chats = getChats({ limit: '5' }, db);
    const family = chats.data.find((chat) => chat.jid === 'family@g.us');

    expect(chats.data.map((chat) => chat.kind)).not.toContain('status');
    expect(family).toMatchObject({
      kind: 'group',
      name: 'Family Group',
      messageCount: 3,
      participantCount: 2,
    });

    const messages = getChatMessages('family@g.us', { limit: '2' }, db);
    expect(messages.data).toHaveLength(2);
    expect(messages.data[0]).toMatchObject({ msgId: 'm5', text: 'voice note' });
    expect(messages.pagination.total).toBe(3);
  });

  it('lists media items with file URLs', () => {
    db = createTestDb();

    const media = getMediaItems({ limit: '10' }, db);

    expect(media.data).toHaveLength(2);
    expect(media.data[0]).toMatchObject({
      mediaType: 'audio',
      mediaPath: '/tmp/voice.ogg',
      fileUrl: '/api/media/file?path=%2Ftmp%2Fvoice.ogg',
    });
  });

  it('does not list media rows without file paths', () => {
    db = createTestDb();
    const insertMessage = db.prepare(`
      INSERT INTO messages (
        source_pk, chat_jid, chat_name, msg_id, sender_jid, sender_name, ts,
        from_me, text, raw_type, message_type, media_type, media_path, media_size
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMessage.run(7, 'family@g.us', 'Family', 'm7', 'bob@s.whatsapp.net', 'Bob', 1_700_432_001, 0, 'missing image', 0, 'image', 'image', '', null);
    insertMessage.run(8, 'family@g.us', 'Family', 'm8', 'bob@s.whatsapp.net', 'Bob', 1_700_432_002, 0, 'missing video', 0, 'video', 'video', null, null);

    const media = getMediaItems({ limit: '10' }, db);

    expect(media.data).toHaveLength(2);
    expect(media.pagination.total).toBe(2);
    expect(media.data.every((item) => item.mediaPath.trim().length > 0)).toBe(true);
  });

  it('searches text and names with snippets', () => {
    db = createTestDb();

    const results = searchMessages({ q: 'family', limit: '10' }, db);

    expect(results.data).toHaveLength(3);
    expect(results.data[0]).toMatchObject({
      chatJid: 'family@g.us',
      chatName: 'Family Group',
    });
    expect(results.data[0].snippet.toLowerCase()).toContain('family');
  });

  it('uses the search index inside the archive when there is one', () => {
    db = createIndexedTestDb();

    // Terms anywhere in the message: only FTS can answer this, LIKE needs the phrase.
    expect(searchMessages({ q: 'hello update', limit: '10' }, db).data.map((result) => result.msgId)).toEqual(['m1']);

    // The index has no contact names; they still find the chat they belong to.
    const results = searchMessages({ q: 'example', limit: '10' }, db);
    expect(results.data).toHaveLength(3);
    expect(results.data.every((result) => result.chatJid === 'alice@s.whatsapp.net')).toBe(true);
    expect(results.data[0]).toMatchObject({
      msgId: 'm6',
      chatName: 'Alice',
    });
  });

  it('counts a message once when both its text and its contact name match', () => {
    db = createIndexedTestDb();

    const results = searchMessages({ q: 'alice', limit: '10' }, db);
    expect(results.data.map((result) => result.msgId)).toEqual(['m6', 'm2', 'm1']);
    expect(results.pagination.total).toBe(3);
  });

  it('matches contact names from the start of a word, not the middle', () => {
    db = createIndexedTestDb();

    expect(searchMessages({ q: 'builder' }, db).data.map((result) => result.msgId)).toEqual(['m3']);
    expect(searchMessages({ q: 'uilder' }, db).pagination.total).toBe(0);
  });

  it('does not match the WhatsApp ID of a sender with no name', () => {
    db = createTestDb();
    db.prepare(`
      INSERT INTO messages (source_pk, chat_jid, chat_name, msg_id, sender_jid, ts, from_me, text, raw_type)
      VALUES (7, 'family@g.us', 'Family', 'unnamed', '15550100@s.whatsapp.net', 1700500000, 0, 'good morning', 0)
    `).run();
    db.exec(ARCHIVE_FTS_SQL);

    expect(searchMessages({ q: 'what' }, db).pagination.total).toBe(0);
  });

  it('finds the media titles wacrawl indexes', () => {
    db = createIndexedTestDb();
    db.prepare("UPDATE messages_fts SET text = text || ' Quarterly Budget' WHERE rowid = 2").run();

    expect(searchMessages({ q: 'quarterly' }, db).data[0]).toMatchObject({
      msgId: 'm2',
      snippet: expect.stringContaining('Quarterly Budget'),
    });
  });

  it('resolves LID chat and sender identifiers to display names', () => {
    db = createTestDb();
    db.prepare('INSERT INTO chats (jid, kind, name, last_message_at) VALUES (?, ?, ?, ?)').run('200000000000002@lid', 'direct', 'Ada', 1_700_604_800);
    db.prepare('INSERT INTO contacts (jid, full_name, first_name, lid) VALUES (?, ?, ?, ?)').run('15550101234@s.whatsapp.net', 'Grace Hopper', 'Grace', '200000000000001@lid');
    const insertMessage = db.prepare(`
      INSERT INTO messages (
        source_pk, chat_jid, chat_name, msg_id, sender_jid, sender_name, ts,
        from_me, text, raw_type, message_type, media_type, media_path, media_size
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMessage.run(7, '200000000000002@lid', '200000000000002@lid', 'm7', null, null, 1_700_518_400, 1, 'lid direct', 0, 'text', null, null, null);
    insertMessage.run(8, 'family@g.us', 'Family', 'm8', '200000000000001@lid', 'IAA=', 1_700_604_800, 0, 'lid group', 0, 'image', 'image', '/tmp/lid.jpg', 25);

    const chats = getChats({ limit: '10' }, db);
    expect(chats.data.find((chat) => chat.jid === '200000000000002@lid')?.name).toBe('Ada');

    const directMessages = getChatMessages('200000000000002@lid', { limit: '10' }, db);
    expect(directMessages.data[0].chatName).toBe('Ada');

    const groupMessages = getChatMessages('family@g.us', { limit: '10' }, db);
    expect(groupMessages.data.find((message) => message.msgId === 'm8')?.senderName).toBe('Grace Hopper');

    const media = getMediaItems({ limit: '10' }, db);
    expect(media.data.find((item) => item.mediaPath === '/tmp/lid.jpg')?.senderName).toBe('Grace Hopper');

    const results = searchMessages({ q: 'lid', limit: '10' }, db);
    expect(results.data.find((result) => result.msgId === 'm7')?.chatName).toBe('Ada');
    expect(results.data.find((result) => result.msgId === 'm8')?.senderName).toBe('Grace Hopper');
  });

  it("lists chats labelled 'dm', which is what real archives use", () => {
    db = createTestDb();
    // The filter used to hard-code 'direct', so every one-to-one chat in a real
    // archive was missing from the Chats page and only groups came back.
    db.prepare('INSERT INTO chats (jid, kind, name, last_message_at) VALUES (?, ?, ?, ?)')
      .run('ada@s.whatsapp.net', 'dm', 'Ada', 1_700_500_000);

    expect(getChats({ limit: '10' }, db).data.map((chat) => chat.jid)).toContain('ada@s.whatsapp.net');
    expect(getChats({ limit: '10', kind: 'direct' }, db).data.map((chat) => chat.jid)).toContain('ada@s.whatsapp.net');
    expect(getChats({ limit: '10', kind: 'group' }, db).data.map((chat) => chat.jid)).not.toContain('ada@s.whatsapp.net');
  });

  it('keeps the status pseudo-chat out of every kind filter', () => {
    db = createTestDb();
    db.prepare('INSERT INTO chats (jid, kind, name, last_message_at) VALUES (?, ?, ?, ?)')
      .run('0@status', 'status', 'WhatsApp Status', 1_700_500_000);

    for (const kind of [undefined, 'all', 'direct', 'group']) {
      expect(getChats({ limit: '10', kind }, db).data.map((chat) => chat.kind)).not.toContain('status');
    }
  });

  it('supports JID filtering in getChats', () => {
    db = createTestDb();
    const chats = getChats({ jid: 'alice@s.whatsapp.net' }, db);
    expect(chats.data).toHaveLength(1);
    expect(chats.data[0].jid).toBe('alice@s.whatsapp.net');
    expect(chats.pagination.total).toBe(1);
  });

  it('excludes group chats and status from getPeople and merges LID contacts', () => {
    db = createTestDb();
    db.prepare('INSERT INTO contacts (jid, full_name, first_name, lid) VALUES (?, ?, ?, ?)').run(
      'merge-test@s.whatsapp.net',
      'Merge Person',
      'Merge',
      '111222333444@lid',
    );
    const insertMessage = db.prepare(`
      INSERT INTO messages (
        source_pk, chat_jid, chat_name, msg_id, sender_jid, sender_name, ts,
        from_me, text, raw_type, message_type, media_type, media_path, media_size
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMessage.run(70, 'family@g.us', 'Family', 'm70', '111222333444@lid', 'IAA=', 1_700_518_400, 0, 'from lid', 0, 'text', null, null, null);
    insertMessage.run(71, 'merge-test@s.whatsapp.net', 'Merge', 'm71', null, null, 1_700_604_800, 1, 'to phone jid', 0, 'text', null, null, null);

    const people = getPeople({ limit: '50' }, db);
    expect(people.data.map((p) => p.jid)).not.toContain('family@g.us');
    expect(people.data.map((p) => p.jid)).not.toContain('111222333444@lid');
    expect(people.data.find((p) => p.jid === 'merge-test@s.whatsapp.net')).toMatchObject({
      messageCount: 2,
      sentByMe: 1,
      sentByThem: 1,
    });
  });
});
