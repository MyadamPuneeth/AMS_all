param databaseServerName string
param outboundIPs array
param migrationIPv4 string

resource database 'Microsoft.DBforPostgreSQL/flexibleServers@2025-08-01' existing = {
  name: databaseServerName
}

// Separate deployment: outbound IPs become known after the web apps exist.
resource appFirewall 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2025-08-01' = [for (ip, i) in outboundIPs: {
  parent: database
  name: 'app-${i}'
  properties: { startIpAddress: ip, endIpAddress: ip }
}]
resource migrationFirewall 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2025-08-01' = {
  parent: database
  name: 'temporary-migration'
  properties: { startIpAddress: migrationIPv4, endIpAddress: migrationIPv4 }
}
