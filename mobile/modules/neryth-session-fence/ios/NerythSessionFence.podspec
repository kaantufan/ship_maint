require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'NerythSessionFence'
  s.version        = package['version']
  s.summary        = 'Atomic no-backup logout intent fence for Neryth Mobile.'
  s.description    = s.summary
  s.license        = { :type => 'UNLICENSED' }
  s.author         = 'Neryth'
  s.homepage       = 'https://neryth.com'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
