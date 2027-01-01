Pod::Spec.new do |s|
  s.name           = 'SessionCookies'
  s.version        = '1.0.0'
  s.summary        = 'Clears the cookies of one address in the web view'
  s.author         = 'OpenCockpit'
  s.homepage       = 'https://github.com/Surething-io/cockpit'
  s.license        = 'MIT'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
