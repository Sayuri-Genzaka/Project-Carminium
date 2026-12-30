//! 歌词解析文档（原生层持有解析结果）。
//!
//! 设计原则：迁移「计算逻辑」和迁移「数据所有权」要一起做。
//! 这里解析 LRC（含逐字时间轴、翻译、音译）后，原文与所有行的元数据都留在原生堆里
//! （ArenaAllocator，随文档释放），JS 侧只持有一个 handle：
//!   - indexAt：二分查找当前行（替代 JS 线性扫描）
//!   - windowJson：只序列化「当前显示需要的那几行」给 JS，不再把整首歌的行/时间轴复制回 JS
//!
//! 解析规则与 electron/lyrics_parse.js 保持一致（桌面歌词 / 任务栏歌词共用语义），
//! 修改规则时两边必须同步。

const std = @import("std");

pub const CLUSTER_MS: i64 = 30;
pub const FALLBACK_LINE_MS: i64 = 6000;

pub const META_HAS_JAPANESE: i32 = 1;
pub const META_HAS_WORDS: i32 = 2;

pub const Word = struct {
    start: i64,
    end: i64,
    text: []const u8,
};

pub const Line = struct {
    time: i64,
    end: i64,
    text: []const u8,
    words: ?[]const Word,
    translation: ?[]const u8,
    translation_words: ?[]const Word,
    romaji: ?[]const u8,
};

pub const Doc = struct {
    arena: std.heap.ArenaAllocator,
    lines: []Line,
    has_japanese: bool,
    has_words: bool,
};

const Entry = struct {
    time: i64,
    text: []const u8,
    words: ?[]const Word,
    is_bg: bool,
    is_roman: bool,
    seq: u32,
};

// ── 文本工具 ──────────────────────────────────────────────────────────

fn isAsciiWs(ch: u8) bool {
    return ch == ' ' or ch == '\t' or ch == '\n' or ch == '\r' or ch == 0x0b or ch == 0x0c;
}

fn trimLeftWs(s: []const u8) []const u8 {
    var a: usize = 0;
    while (a < s.len) {
        if (isAsciiWs(s[a])) {
            a += 1;
            continue;
        }
        if (a + 1 < s.len and s[a] == 0xC2 and s[a + 1] == 0xA0) {
            a += 2;
            continue;
        }
        if (a + 2 < s.len and s[a] == 0xE3 and s[a + 1] == 0x80 and s[a + 2] == 0x80) {
            a += 3;
            continue;
        }
        break;
    }
    return s[a..];
}

fn trimWs(s: []const u8) []const u8 {
    const left = trimLeftWs(s);
    var b: usize = left.len;
    while (b > 0) {
        if (isAsciiWs(left[b - 1])) {
            b -= 1;
            continue;
        }
        if (b >= 2 and left[b - 2] == 0xC2 and left[b - 1] == 0xA0) {
            b -= 2;
            continue;
        }
        if (b >= 3 and left[b - 3] == 0xE3 and left[b - 2] == 0x80 and left[b - 1] == 0x80) {
            b -= 3;
            continue;
        }
        break;
    }
    return left[0..b];
}

fn isDigit(ch: u8) bool {
    return ch >= '0' and ch <= '9';
}

fn twoDigits(s: []const u8, at: usize) ?u32 {
    if (at + 2 > s.len) return null;
    if (!isDigit(s[at]) or !isDigit(s[at + 1])) return null;
    return @as(u32, s[at] - '0') * 10 + @as(u32, s[at + 1] - '0');
}

fn containsKana(s: []const u8) bool {
    var i: usize = 0;
    while (i < s.len) {
        const b0 = s[i];
        if (b0 == 0xE3 and i + 2 < s.len and s[i + 1] >= 0x81 and s[i + 1] <= 0x83) return true;
        if (b0 < 0x80) {
            i += 1;
        } else if (b0 >= 0xF0) {
            i += 4;
        } else if (b0 >= 0xE0) {
            i += 3;
        } else {
            i += 2;
        }
    }
    return false;
}

// ── 时间标签 / 词级标签 ───────────────────────────────────────────────

const TimeTag = struct { start: usize, end: usize, ms: i64 };

/// 等价于 JS 正则 \[(\d{2}):(\d{2})(?:[.:](\d{2,3}))?\]
fn matchTimeTagAt(s: []const u8, pos: usize) ?TimeTag {
    if (pos >= s.len or s[pos] != '[') return null;
    if (pos + 7 > s.len) return null;
    const mm = twoDigits(s, pos + 1) orelse return null;
    if (s[pos + 3] != ':') return null;
    const ss = twoDigits(s, pos + 4) orelse return null;
    const base: i64 = @as(i64, mm) * 60000 + @as(i64, ss) * 1000;
    const i = pos + 6;
    if (i < s.len and (s[i] == '.' or s[i] == ':')) {
        // 3 位毫秒优先（贪婪），其次 2 位（×10）
        if (i + 4 < s.len and isDigit(s[i + 1]) and isDigit(s[i + 2]) and isDigit(s[i + 3]) and s[i + 4] == ']') {
            const f: i64 = @as(i64, s[i + 1] - '0') * 100 + @as(i64, s[i + 2] - '0') * 10 + @as(i64, s[i + 3] - '0');
            return .{ .start = pos, .end = i + 5, .ms = base + f };
        }
        if (i + 3 < s.len and isDigit(s[i + 1]) and isDigit(s[i + 2]) and s[i + 3] == ']') {
            const f: i64 = (@as(i64, s[i + 1] - '0') * 10 + @as(i64, s[i + 2] - '0')) * 10;
            return .{ .start = pos, .end = i + 4, .ms = base + f };
        }
        return null;
    }
    if (i < s.len and s[i] == ']') return .{ .start = pos, .end = i + 1, .ms = base };
    return null;
}

fn nextTimeTag(s: []const u8, from: usize) ?TimeTag {
    var i = from;
    while (i < s.len) : (i += 1) {
        if (s[i] == '[') {
            if (matchTimeTagAt(s, i)) |t| return t;
        }
    }
    return null;
}

const WordTag = struct { end: usize, text_end: usize, ms: i64 };

/// 等价于 JS 正则 <(\d{2}):(\d{2})[.:](\d{2,3})>
fn matchWordTagAt(s: []const u8, pos: usize) ?WordTag {
    if (pos >= s.len or s[pos] != '<') return null;
    if (pos + 8 > s.len) return null;
    const mm = twoDigits(s, pos + 1) orelse return null;
    if (s[pos + 3] != ':') return null;
    const ss = twoDigits(s, pos + 4) orelse return null;
    const sep = s[pos + 6];
    if (sep != '.' and sep != ':') return null;
    const base: i64 = @as(i64, mm) * 60000 + @as(i64, ss) * 1000;
    var frac_ms: i64 = 0;
    var after: usize = 0;
    if (pos + 10 < s.len and isDigit(s[pos + 7]) and isDigit(s[pos + 8]) and isDigit(s[pos + 9]) and s[pos + 10] == '>') {
        frac_ms = @as(i64, s[pos + 7] - '0') * 100 + @as(i64, s[pos + 8] - '0') * 10 + @as(i64, s[pos + 9] - '0');
        after = pos + 11;
    } else if (pos + 9 < s.len and isDigit(s[pos + 7]) and isDigit(s[pos + 8]) and s[pos + 9] == '>') {
        frac_ms = (@as(i64, s[pos + 7] - '0') * 10 + @as(i64, s[pos + 8] - '0')) * 10;
        after = pos + 10;
    } else {
        return null;
    }
    var text_end = after;
    while (text_end < s.len and s[text_end] != '<') : (text_end += 1) {}
    return .{ .end = after, .text_end = text_end, .ms = base + frac_ms };
}

const Body = struct {
    text: []const u8,
    words: ?[]const Word,
};

fn parseWords(arena: std.mem.Allocator, body: []const u8, line_time: i64) !Body {
    const TmpWord = struct { start: i64, end: i64, text: []const u8 };
    var list: std.ArrayList(TmpWord) = .empty;
    var first_index: usize = 0;
    var has_first = false;
    var cursor: usize = 0;
    while (cursor < body.len) {
        const lt = std.mem.indexOfScalarPos(u8, body, cursor, '<') orelse break;
        if (matchWordTagAt(body, lt)) |m| {
            if (!has_first) {
                first_index = lt;
                has_first = true;
            }
            try list.append(arena, .{ .start = m.ms, .end = -1, .text = body[m.end..m.text_end] });
            cursor = m.text_end;
        } else {
            cursor = lt + 1;
        }
    }
    if (list.items.len == 0) return .{ .text = body, .words = null };

    // JS: const leading = firstIndex > 0 ? rawText.slice(0, firstIndex) : '';
    //     if (leading.trim()) words.unshift({ start: lineTime, text: leading });
    if (first_index > 0 and trimWs(body[0..first_index]).len > 0) {
        try list.insert(arena, 0, .{ .start = line_time, .end = -1, .text = body[0..first_index] });
    }

    const n = list.items.len;
    var i: usize = 0;
    while (i < n) : (i += 1) {
        list.items[i].end = if (i + 1 < n) list.items[i + 1].start else -1;
    }
    if (list.items[n - 1].end == -1) list.items[n - 1].end = list.items[n - 1].start;
    if (list.items[n - 1].text.len == 0 and n > 1) {
        list.items[n - 2].end = list.items[n - 1].start;
        list.items.len = n - 1;
    }

    var total: usize = 0;
    for (list.items) |w| total += w.text.len;
    const text = try arena.alloc(u8, total);
    var off: usize = 0;
    for (list.items) |w| {
        @memcpy(text[off .. off + w.text.len], w.text);
        off += w.text.len;
    }

    const ws = try arena.alloc(Word, list.items.len);
    for (list.items, 0..) |w, idx| {
        ws[idx] = .{ .start = w.start, .end = w.end, .text = w.text };
    }
    return .{ .text = text, .words = ws };
}

const Tagged = struct { body: []const u8, is_bg: bool, is_roman: bool };

/// 等价于 JS 正则 /^\[(?:s:([^\]]*)|bg|rm)\]\s*/ 反复剥离
fn stripLeadingTags(input: []const u8) Tagged {
    var body = input;
    var is_bg = false;
    var is_roman = false;
    while (body.len > 0 and body[0] == '[') {
        if (std.mem.startsWith(u8, body, "[bg]")) {
            is_bg = true;
            body = trimLeftWs(body[4..]);
            continue;
        }
        if (std.mem.startsWith(u8, body, "[rm]")) {
            is_roman = true;
            body = trimLeftWs(body[4..]);
            continue;
        }
        if (std.mem.startsWith(u8, body, "[s:")) {
            const close_tok = std.mem.indexOfScalarPos(u8, body, 3, ']') orelse break;
            body = trimLeftWs(body[close_tok + 1 ..]);
            continue;
        }
        break;
    }
    return .{ .body = body, .is_bg = is_bg, .is_roman = is_roman };
}

// ── 文档解析 ──────────────────────────────────────────────────────────

fn entryLess(_: void, a: Entry, b: Entry) bool {
    if (a.time != b.time) return a.time < b.time;
    return a.seq < b.seq;
}

pub fn parse(backing: std.mem.Allocator, src: []const u8) !*Doc {
    const doc = try backing.create(Doc);
    errdefer backing.destroy(doc);
    doc.* = .{
        .arena = std.heap.ArenaAllocator.init(backing),
        .lines = &.{},
        .has_japanese = false,
        .has_words = false,
    };
    errdefer doc.arena.deinit();
    const a = doc.arena.allocator();
    // 文档必须自己持有原文：入参 src 来自调用方缓冲区（JS Buffer / 栈内存），
    // 解析出的行/词切片若指向它，调用返回后就是悬垂引用。
    const src_owned = try a.dupe(u8, src);

    var entries: std.ArrayList(Entry) = .empty;
    var seq: u32 = 0;

    var pos: usize = 0;
    while (pos <= src_owned.len) {
        const nl = std.mem.indexOfScalarPos(u8, src_owned, pos, '\n');
        const end = nl orelse src_owned.len;
        const raw_line = src_owned[pos..end];
        pos = end + 1;

        const line = trimWs(raw_line);
        if (line.len > 0) {
            var times_buf: [64]i64 = undefined;
            var times_len: usize = 0;
            var last_idx: usize = 0;
            var scan: usize = 0;
            while (scan < line.len) {
                const tag = nextTimeTag(line, scan) orelse break;
                if (times_len < times_buf.len) {
                    times_buf[times_len] = tag.ms;
                    times_len += 1;
                }
                last_idx = tag.end;
                scan = tag.end;
            }
            if (times_len > 0) {
                const body0 = trimWs(line[last_idx..]);
                const tagged = stripLeadingTags(body0);
                const parsed = try parseWords(a, tagged.body, times_buf[0]);
                if (parsed.text.len > 0) {
                    for (times_buf[0..times_len]) |t| {
                        try entries.append(a, .{
                            .time = t,
                            .text = parsed.text,
                            .words = parsed.words,
                            .is_bg = tagged.is_bg,
                            .is_roman = tagged.is_roman,
                            .seq = seq,
                        });
                        seq +%= 1;
                    }
                }
            }
        }
        if (nl == null) break;
    }

    std.sort.insertion(Entry, entries.items, {}, entryLess);

    var lines: std.ArrayList(Line) = .empty;
    const es = entries.items;
    var k: usize = 0;
    while (k < es.len) {
        var j = k + 1;
        while (j < es.len and (es[j].time - es[k].time) <= CLUSTER_MS) : (j += 1) {}

        var head_idx: usize = k;
        var second_idx: ?usize = null;
        var normal_count: usize = 0;
        var roman_idx: ?usize = null;
        var ci: usize = k;
        while (ci < j) : (ci += 1) {
            const e = es[ci];
            if (!e.is_bg and !e.is_roman) {
                if (normal_count == 0) head_idx = ci else if (normal_count == 1) second_idx = ci;
                normal_count += 1;
            }
            if (roman_idx == null and !e.is_bg and e.is_roman) roman_idx = ci;
        }
        if (normal_count == 0) {
            head_idx = k;
            second_idx = if (j - k >= 2) k + 1 else null;
        }

        const head = es[head_idx];
        var item: Line = .{
            .time = head.time,
            .end = 0,
            .text = head.text,
            .words = head.words,
            .translation = null,
            .translation_words = null,
            .romaji = null,
        };
        if (second_idx) |si| {
            const sec = es[si];
            item.translation = sec.text;
            item.translation_words = sec.words;
            if (sec.words != null) doc.has_words = true;
        }
        if (roman_idx) |ri| item.romaji = es[ri].text;
        if (head.words != null) doc.has_words = true;
        if (containsKana(item.text) or (item.translation != null and containsKana(item.translation.?))) {
            doc.has_japanese = true;
        }
        try lines.append(a, item);
        k = j;
    }

    var li: usize = 0;
    while (li < lines.items.len) : (li += 1) {
        const next_time: ?i64 = if (li + 1 < lines.items.len) lines.items[li + 1].time else null;
        lines.items[li].end = next_time orelse (lines.items[li].time + FALLBACK_LINE_MS);
    }
    doc.lines = try lines.toOwnedSlice(a);
    return doc;
}

fn destroyDoc(doc: *Doc) void {
    const backing = std.heap.c_allocator;
    doc.arena.deinit();
    backing.destroy(doc);
}

// ── 句柄表 ────────────────────────────────────────────────────────────

// 调用方（koffi / Node 主线程）是单线的；这里用原子自旋锁兜底并发，不依赖 Io 运行时。
const SpinLock = struct {
    state: std.atomic.Value(u32) = std.atomic.Value(u32).init(0),

    fn lock(self: *SpinLock) void {
        while (self.state.cmpxchgWeak(0, 1, .acquire, .monotonic) != null) {
            std.atomic.spinLoopHint();
        }
    }

    fn unlock(self: *SpinLock) void {
        self.state.store(0, .release);
    }
};

var g_mutex: SpinLock = .{};
var g_map: ?std.AutoHashMap(u64, *Doc) = null;
var g_next: u64 = 1;

fn getDocLocked(handle: u64) ?*Doc {
    if (handle == 0) return null;
    if (g_map) |*m| return m.get(handle);
    return null;
}

pub fn open(src: []const u8) u64 {
    const doc = parse(std.heap.c_allocator, src) catch return 0;
    g_mutex.lock();
    defer g_mutex.unlock();
    if (g_map == null) g_map = std.AutoHashMap(u64, *Doc).init(std.heap.c_allocator);
    const h = g_next;
    g_next +%= 1;
    if (g_next == 0) g_next = 1;
    g_map.?.put(h, doc) catch {
        destroyDoc(doc);
        return 0;
    };
    return h;
}

pub fn close(handle: u64) void {
    g_mutex.lock();
    var doc: ?*Doc = null;
    if (g_map) |*m| {
        if (m.fetchRemove(handle)) |kv| doc = kv.value;
    }
    g_mutex.unlock();
    if (doc) |d| destroyDoc(d);
}

pub fn count(handle: u64) u32 {
    g_mutex.lock();
    defer g_mutex.unlock();
    const doc = getDocLocked(handle) orelse return 0;
    return @intCast(doc.lines.len);
}

pub fn meta(handle: u64) i32 {
    g_mutex.lock();
    defer g_mutex.unlock();
    const doc = getDocLocked(handle) orelse return 0;
    var out: i32 = 0;
    if (doc.has_japanese) out |= META_HAS_JAPANESE;
    if (doc.has_words) out |= META_HAS_WORDS;
    return out;
}

fn indexAtDoc(doc: *const Doc, pos: i64) i32 {
    const ls = doc.lines;
    var lo: usize = 0;
    var hi: usize = ls.len;
    while (lo < hi) {
        const mid = lo + (hi - lo) / 2;
        if (ls[mid].time <= pos) lo = mid + 1 else hi = mid;
    }
    return if (lo == 0) -1 else @intCast(lo - 1);
}

pub fn indexAt(handle: u64, pos_ms: i64) i32 {
    g_mutex.lock();
    defer g_mutex.unlock();
    const doc = getDocLocked(handle) orelse return -1;
    return indexAtDoc(doc, pos_ms);
}

// ── 窗口 JSON 序列化 ──────────────────────────────────────────────────

const Sink = struct {
    buf: ?[]u8,
    len: usize = 0,
    overflow: bool = false,

    fn put(self: *Sink, bytes: []const u8) void {
        if (self.buf) |b| {
            if (self.len + bytes.len <= b.len) {
                @memcpy(b[self.len .. self.len + bytes.len], bytes);
            } else {
                self.overflow = true;
            }
        }
        self.len += bytes.len;
    }

    fn ch(self: *Sink, c: u8) void {
        const one = [_]u8{c};
        self.put(&one);
    }

    fn num(self: *Sink, v: i64) void {
        var tmp: [32]u8 = undefined;
        const s = std.fmt.bufPrint(&tmp, "{d}", .{v}) catch return;
        self.put(s);
    }

    fn str(self: *Sink, s: []const u8) void {
        self.ch('"');
        const hex = "0123456789abcdef";
        var i: usize = 0;
        while (i < s.len) : (i += 1) {
            const c = s[i];
            switch (c) {
                '"' => self.put("\\\""),
                '\\' => self.put("\\\\"),
                '\n' => self.put("\\n"),
                '\r' => self.put("\\r"),
                '\t' => self.put("\\t"),
                0x08 => self.put("\\b"),
                0x0c => self.put("\\f"),
                else => {
                    if (c < 0x20) {
                        const esc = [_]u8{ '\\', 'u', '0', '0', hex[c >> 4], hex[c & 0x0f] };
                        self.put(&esc);
                    } else {
                        self.ch(c);
                    }
                },
            }
        }
        self.ch('"');
    }

    fn wordList(self: *Sink, ws: ?[]const Word) void {
        if (ws) |arr| {
            self.ch('[');
            for (arr, 0..) |w, idx| {
                if (idx > 0) self.ch(',');
                self.put("{\"start\":");
                self.num(w.start);
                self.put(",\"end\":");
                self.num(w.end);
                self.put(",\"text\":");
                self.str(w.text);
                self.ch('}');
            }
            self.ch(']');
        } else {
            self.put("null");
        }
    }
};

fn writeWindow(doc: *const Doc, start: i32, want: i32, sink: *Sink) void {
    sink.ch('[');
    if (start >= 0 and want > 0) {
        const s: usize = @intCast(start);
        if (s < doc.lines.len) {
            var end: usize = s + @as(usize, @intCast(want));
            if (end > doc.lines.len) end = doc.lines.len;
            var i = s;
            while (i < end) : (i += 1) {
                if (i > s) sink.ch(',');
                const ln = doc.lines[i];
                sink.put("{\"time\":");
                sink.num(ln.time);
                sink.put(",\"end\":");
                sink.num(ln.end);
                sink.put(",\"text\":");
                sink.str(ln.text);
                sink.put(",\"words\":");
                sink.wordList(ln.words);
                if (ln.translation) |t| {
                    sink.put(",\"translation\":");
                    sink.str(t);
                }
                if (ln.translation_words) |tw| {
                    sink.put(",\"translationWords\":");
                    sink.wordList(tw);
                }
                if (ln.romaji) |r| {
                    sink.put(",\"romaji\":");
                    sink.str(r);
                }
                sink.ch('}');
            }
        }
    }
    sink.ch(']');
}

/// 返回写入字节数；缓冲区不足返回 -所需字节数；句柄无效返回 -1。
pub fn windowJson(handle: u64, start: i32, want: i32, out: []u8) i32 {
    g_mutex.lock();
    defer g_mutex.unlock();
    const doc = getDocLocked(handle) orelse return -1;
    var probe = Sink{ .buf = null };
    writeWindow(doc, start, want, &probe);
    if (probe.len > std.math.maxInt(i32)) return -1;
    if (probe.len > out.len) return -@as(i32, @intCast(probe.len));
    var sink = Sink{ .buf = out };
    writeWindow(doc, start, want, &sink);
    if (sink.overflow) return -@as(i32, @intCast(sink.len));
    return @intCast(sink.len);
}