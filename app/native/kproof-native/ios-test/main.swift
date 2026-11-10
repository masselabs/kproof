import Foundation

// Line protocol for drive.mjs:
//   generate                 -> "ok <handle> <spki base64>"
//   unwrap <handle> <b64>    -> "ok <plain base64>" | "err <message>"
//   discard <handle>         -> "ok <keys left>"
let core = SessionKeyCore()
while let line = readLine() {
  let parts = line.split(separator: " ").map(String.init)
  do {
    switch parts.first {
    case "generate":
      let (handle, spki) = try core.generate()
      print("ok \(handle) \(spki.base64EncodedString())")
    case "unwrap":
      guard parts.count == 3, let block = Data(base64Encoded: parts[2]) else { print("err bad input"); break }
      print("ok \(try core.unwrap(handle: parts[1], block: block).base64EncodedString())")
    case "discard":
      core.discard(handle: parts[1])
      print("ok \(core.count)")
    default:
      print("err unknown command")
    }
  } catch {
    print("err \(error)")
  }
  fflush(stdout)
}
