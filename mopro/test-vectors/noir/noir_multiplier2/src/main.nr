// mopro's test circuit (the mopro template's multiplier). Built by
// scripts/mopro-test-vectors.sh into ../noir_multiplier2.json.
fn main(a: Field, b: Field) -> pub Field {
    a * b
}
