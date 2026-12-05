require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'hadaf-native'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = 'https://hadaf.co.in'
  s.platforms      = { :ios => '16.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.frameworks = [
    'FamilyControls',
    'ManagedSettings',
    'DeviceActivity',
    'UserNotifications',
    'AVFoundation',
    'AudioToolbox',
    'Network',
    'SwiftUI'
  ]

  # Only compile main-app Swift sources (exclude App Extension subdirectories)
  s.source_files = "ios/*.{h,m,mm,swift,hpp,cpp}"
end
