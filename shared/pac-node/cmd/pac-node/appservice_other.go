//go:build !darwin && !windows

package main

func appServiceInstall(appServiceSpec) error {
	return appServiceFail("unsupported", "PAC starts this device's service itself on this system")
}

func appServiceUninstall(_ string) error {
	return appServiceFail("unsupported", "PAC starts this device's service itself on this system")
}

func appServiceStatus() appServiceState {
	return appServiceState{OK: true, Supported: false}
}
