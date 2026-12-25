cask "dmmgamebrowser" do
  version "1.0.0"
  sha256 :no_check

  url "https://github.com/YoisakiKnd/DMMGameBrowser/releases/download/v#{version}/DMMGameBrowser-v#{version}-macos-arm64.tar.gz"
  name "DMMGameBrowser"
  desc "Low-memory, multi-tab DMM & FANZA game browser (C++20 core + CEF 158 with H.264/AAC)"
  homepage "https://github.com/YoisakiKnd/DMMGameBrowser"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on arch: :arm64
  depends_on macos: ">= :ventura"

  app "DMMGameBrowser-v#{version}-macos-arm64/DMMGameBrowser.app"
  binary "#{appdir}/DMMGameBrowser.app/Contents/MacOS/dgb-launcher", target: "dmmgamebrowser"

  caveats <<~EOS
    DMMGameBrowser is not notarized with an Apple Developer certificate.
    If macOS Gatekeeper blocks opening the app, run:
      xattr -dr com.apple.quarantine /Applications/DMMGameBrowser.app
  EOS

  zap trash: [
    "~/Library/Application Support/DMMGameBrowser",
  ]
end
