Pod::Spec.new do |s|
  s.name           = 'DeviceKey'
  s.version        = '0.0.1'
  s.summary        = 'Non-exportable P-256 device key and start-up privacy settings (T-911 R1, R3, R8)'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Autopilot'
  s.homepage       = 'https://github.com/coleseph/autopilot'
  s.platforms      = { :ios => '17.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
