pub fn indent_width(line: &str) -> usize {
    let mut width = 0;
    for ch in line.chars() {
        match ch {
            '\t' => width += 4 - width % 4,
            ' ' => width += 1,
            _ => break,
        }
    }
    width
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tabs_after_spaces_advance_to_the_next_stop() {
        assert_eq!(indent_width("  \t- a"), 4);
        assert_eq!(indent_width("\t  - a"), 6);
        assert_eq!(indent_width(" \t \t- a"), 8);
    }
}
