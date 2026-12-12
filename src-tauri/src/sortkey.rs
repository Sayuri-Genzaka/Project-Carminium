use pinyin::ToPinyin;

const HIRAGANA_DIGRAPHS: &[(&str, &str)] = &[
    ("きゃ", "kya"), ("きゅ", "kyu"), ("きょ", "kyo"),
    ("しゃ", "sha"), ("しゅ", "shu"), ("しょ", "sho"),
    ("ちゃ", "cha"), ("ちゅ", "chu"), ("ちょ", "cho"),
    ("にゃ", "nya"), ("にゅ", "nyu"), ("にょ", "nyo"),
    ("ひゃ", "hya"), ("ひゅ", "hyu"), ("ひょ", "hyo"),
    ("みゃ", "mya"), ("みゅ", "myu"), ("みょ", "myo"),
    ("りゃ", "rya"), ("りゅ", "ryu"), ("りょ", "ryo"),
    ("ぎゃ", "gya"), ("ぎゅ", "gyu"), ("ぎょ", "gyo"),
    ("じゃ", "ja"),  ("じゅ", "ju"),  ("じょ", "jo"),
    ("びゃ", "bya"), ("びゅ", "byu"), ("びょ", "byo"),
    ("ぴゃ", "pya"), ("ぴゅ", "pyu"), ("ぴょ", "pyo"),
];

const KATAKANA_DIGRAPHS: &[(&str, &str)] = &[
    ("キャ", "kya"), ("キュ", "kyu"), ("キョ", "kyo"),
    ("シャ", "sha"), ("シュ", "shu"), ("ショ", "sho"),
    ("チャ", "cha"), ("チュ", "chu"), ("チョ", "cho"),
    ("ニャ", "nya"), ("ニュ", "nyu"), ("ニョ", "nyo"),
    ("ヒャ", "hya"), ("ヒュ", "hyu"), ("ヒョ", "hyo"),
    ("ミャ", "mya"), ("ミュ", "myu"), ("ミョ", "myo"),
    ("リャ", "rya"), ("リュ", "ryu"), ("リョ", "ryo"),
    ("ギャ", "gya"), ("ギュ", "gyu"), ("ギョ", "gyo"),
    ("ジャ", "ja"),  ("ジュ", "ju"),  ("ジョ", "jo"),
    ("ビャ", "bya"), ("ビュ", "byu"), ("ビョ", "byo"),
    ("ピャ", "pya"), ("ピュ", "pyu"), ("ピョ", "pyo"),
    ("ファ", "fa"),  ("フィ", "fi"),  ("フェ", "fe"),  ("フォ", "fo"),
    ("ティ", "ti"),  ("ディ", "di"),  ("トゥ", "tu"),  ("ドゥ", "du"),
    ("ウィ", "wi"),  ("ウェ", "we"),  ("ウォ", "wo"),
    ("ツァ", "tsa"), ("ツィ", "tsi"), ("ツェ", "tse"), ("ツォ", "tso"),
    ("ジェ", "je"),  ("チェ", "che"),
];

fn single_kana_to_romaji(c: char) -> Option<&'static str> {
    match c {
        // Hiragana
        'あ' | 'ぁ' => Some("a"),
        'い' | 'ぃ' => Some("i"),
        'う' | 'ぅ' => Some("u"),
        'え' | 'ぇ' => Some("e"),
        'お' | 'ぉ' => Some("o"),
        'か' => Some("ka"), 'き' => Some("ki"), 'く' => Some("ku"), 'け' => Some("ke"), 'こ' => Some("ko"),
        'さ' => Some("sa"), 'し' => Some("shi"), 'す' => Some("su"), 'せ' => Some("se"), 'そ' => Some("so"),
        'た' => Some("ta"), 'ち' => Some("chi"), 'つ' => Some("tsu"), 'て' => Some("te"), 'と' => Some("to"),
        'な' => Some("na"), 'に' => Some("ni"), 'ぬ' => Some("nu"), 'ね' => Some("ne"), 'の' => Some("no"),
        'は' => Some("ha"), 'ひ' => Some("hi"), 'ふ' => Some("fu"), 'へ' => Some("he"), 'ほ' => Some("ho"),
        'ま' => Some("ma"), 'み' => Some("mi"), 'む' => Some("mu"), 'め' => Some("me"), 'も' => Some("mo"),
        'や' | 'ゃ' => Some("ya"), 'ゆ' | 'ゅ' => Some("yu"), 'よ' | 'ょ' => Some("yo"),
        'ら' => Some("ra"), 'り' => Some("ri"), 'る' => Some("ru"), 'れ' => Some("re"), 'ろ' => Some("ro"),
        'わ' | 'ゎ' => Some("wa"), 'を' => Some("wo"), 'ん' => Some("n"),
        'が' => Some("ga"), 'ぎ' => Some("gi"), 'ぐ' => Some("gu"), 'げ' => Some("ge"), 'ご' => Some("go"),
        'ざ' => Some("za"), 'じ' => Some("ji"), 'ず' => Some("zu"), 'ぜ' => Some("ze"), 'ぞ' => Some("zo"),
        'だ' => Some("da"), 'ぢ' => Some("ji"), 'づ' => Some("zu"), 'で' => Some("de"), 'ど' => Some("do"),
        'ば' => Some("ba"), 'び' => Some("bi"), 'ぶ' => Some("bu"), 'べ' => Some("be"), 'ぼ' => Some("bo"),
        'ぱ' => Some("pa"), 'ぴ' => Some("pi"), 'ぷ' => Some("pu"), 'ぺ' => Some("pe"), 'ぽ' => Some("po"),
        // Katakana
        'ア' | 'ァ' => Some("a"),
        'イ' | 'ィ' => Some("i"),
        'ウ' | 'ゥ' => Some("u"),
        'エ' | 'ェ' => Some("e"),
        'オ' | 'ォ' => Some("o"),
        'カ' | 'ヵ' => Some("ka"), 'キ' => Some("ki"), 'ク' => Some("ku"), 'ケ' => Some("ke"), 'コ' => Some("ko"),
        'サ' => Some("sa"), 'シ' => Some("shi"), 'ス' => Some("su"), 'セ' => Some("se"), 'ソ' => Some("so"),
        'タ' => Some("ta"), 'チ' => Some("chi"), 'ツ' => Some("tsu"), 'テ' => Some("te"), 'ト' => Some("to"),
        'ナ' => Some("na"), 'ニ' => Some("ni"), 'ヌ' => Some("nu"), 'ネ' => Some("ne"), 'ノ' => Some("no"),
        'ハ' => Some("ha"), 'ヒ' => Some("hi"), 'フ' => Some("fu"), 'ヘ' => Some("he"), 'ホ' => Some("ho"),
        'マ' => Some("ma"), 'ミ' => Some("mi"), 'ム' => Some("mu"), 'メ' => Some("me"), 'モ' => Some("mo"),
        'ヤ' | 'ャ' => Some("ya"), 'ユ' | 'ュ' => Some("yu"), 'ヨ' | 'ョ' => Some("yo"),
        'ラ' => Some("ra"), 'リ' => Some("ri"), 'ル' => Some("ru"), 'レ' => Some("re"), 'ロ' => Some("ro"),
        'ワ' | 'ヮ' => Some("wa"), 'ヲ' => Some("wo"), 'ン' => Some("n"),
        'ガ' | 'ヶ' => Some("ga"), 'ギ' => Some("gi"), 'グ' => Some("gu"), 'ゲ' => Some("ge"), 'ゴ' => Some("go"),
        'ザ' => Some("za"), 'ジ' => Some("ji"), 'ズ' => Some("zu"), 'ゼ' => Some("ze"), 'ゾ' => Some("zo"),
        'ダ' => Some("da"), 'ヂ' => Some("ji"), 'ヅ' => Some("zu"), 'デ' => Some("de"), 'ド' => Some("do"),
        'バ' => Some("ba"), 'ビ' => Some("bi"), 'ブ' => Some("bu"), 'ベ' => Some("be"), 'ボ' => Some("bo"),
        'パ' => Some("pa"), 'ピ' => Some("pi"), 'プ' => Some("pu"), 'ペ' => Some("pe"), 'ポ' => Some("po"),
        'ヴ' => Some("vu"),
        _ => None,
    }
}

fn fold_latin_char(c: char) -> Option<char> {
    match c {
        'À'..='Å' | 'à'..='å' => Some('a'),
        'Ç' | 'ç' => Some('c'),
        'È'..='Ë' | 'è'..='ë' => Some('e'),
        'Ì'..='Ï' | 'ì'..='ï' => Some('i'),
        'Ñ' | 'ñ' => Some('n'),
        'Ò'..='Ö' | 'Ø' | 'ò'..='ö' | 'ø' => Some('o'),
        'Ù'..='Ü' | 'ù'..='ü' => Some('u'),
        'Ý' | 'ý' | 'ÿ' => Some('y'),
        _ => None,
    }
}

fn convert_kana(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    let mut rest = input;
    let mut geminate = false;

    while !rest.is_empty() {
        let mut matched: Option<(&str, usize)> = None;
        for &(k, v) in HIRAGANA_DIGRAPHS.iter().chain(KATAKANA_DIGRAPHS.iter()) {
            if rest.starts_with(k) {
                matched = Some((v, k.len()));
                break;
            }
        }

        if let Some((romaji, bytes)) = matched {
            if geminate {
                if let Some(first) = romaji.chars().next() {
                    if "kgsztcpbhjmrwdn".contains(first) {
                        out.push(first);
                    }
                }
                geminate = false;
            }
            out.push_str(romaji);
            rest = &rest[bytes..];
            continue;
        }

        let Some(c) = rest.chars().next() else { break };
        rest = &rest[c.len_utf8()..];

        if c == 'っ' || c == 'ッ' {
            geminate = true;
            continue;
        }
        if c == 'ー' {
            geminate = false;
            continue;
        }

        if let Some(romaji) = single_kana_to_romaji(c) {
            if geminate {
                if let Some(first) = romaji.chars().next() {
                    if "kgsztcpbhjmrwdn".contains(first) {
                        out.push(first);
                    }
                }
                geminate = false;
            }
            out.push_str(romaji);
        } else {
            geminate = false;
            out.push(c);
        }
    }

    out
}

/// Convert Chinese (Pinyin), Japanese (Hiragana/Katakana -> Romaji), and Latin text
/// into a lowercase ASCII alphanumeric sort key matching `electron/sortkey.js`.
pub fn make_sort_key(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "zzz".to_string();
    }

    let after_kana = convert_kana(trimmed);
    let mut out = String::with_capacity(after_kana.len() * 2);

    for c in after_kana.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if let Some(py) = c.to_pinyin() {
            out.push_str(py.plain());
        } else if let Some(folded) = fold_latin_char(c) {
            out.push(folded);
        } else if ('\u{FF10}'..='\u{FF19}').contains(&c) {
            // Fullwidth digits ０-９
            out.push((b'0' + (c as u32 - 0xFF10) as u8) as char);
        } else if ('\u{FF21}'..='\u{FF3A}').contains(&c) {
            // Fullwidth uppercase Ａ-Ｚ
            out.push((b'a' + (c as u32 - 0xFF21) as u8) as char);
        } else if ('\u{FF41}'..='\u{FF5A}').contains(&c) {
            // Fullwidth lowercase ａ-ｚ
            out.push((b'a' + (c as u32 - 0xFF41) as u8) as char);
        }
    }

    if out.is_empty() {
        "zzz".to_string()
    } else {
        out
    }
}

/// Return `A`–`Z` based on the romanized sort key, or `#` for digits / symbols / empty.
pub fn make_first_letter(text: &str) -> String {
    let key = make_sort_key(text);
    if key.is_empty() || key == "zzz" {
        return "#".to_string();
    }
    match key.as_bytes().first().copied() {
        Some(b) if b.is_ascii_alphabetic() => (b.to_ascii_uppercase() as char).to_string(),
        _ => "#".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_chinese_pinyin() {
        assert_eq!(make_first_letter("周杰伦"), "Z");
        assert_eq!(make_sort_key("周杰伦"), "zhoujielun");
        assert_eq!(make_first_letter("洛天依"), "L");
        assert_eq!(make_first_letter("知否知否"), "Z");
        assert_eq!(make_first_letter("暗香"), "A");
    }

    #[test]
    fn test_japanese_kana() {
        assert_eq!(make_first_letter("さくら"), "S");
        assert_eq!(make_sort_key("きゃりー"), "kyari");
        assert_eq!(make_first_letter("アニメ"), "A");
        assert_eq!(make_sort_key("カップ"), "kappu");
    }

    #[test]
    fn test_ascii_and_symbols() {
        assert_eq!(make_first_letter("Alan Walker"), "A");
        assert_eq!(make_first_letter("12345"), "#");
        assert_eq!(make_first_letter("???"), "#");
        assert_eq!(make_first_letter(""), "#");
    }
}
