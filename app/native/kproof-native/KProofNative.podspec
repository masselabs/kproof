require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "KProofNative"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/masselabs/kproof"
  s.license      = "MIT"
  s.authors      = "Masse Labs"
  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/masselabs/kproof.git", :tag => "#{s.version}" }
  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.frameworks   = "Security", "DeviceCheck"
  s.swift_version = "5.9"
  # The Objective-C module imports the generated KProofNative-Swift.h.
  s.pod_target_xcconfig = { "DEFINES_MODULE" => "YES" }
  install_modules_dependencies(s)
end
