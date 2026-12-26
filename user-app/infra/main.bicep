targetScope = 'resourceGroup'

@description('Verify subscription-wide free meters and expiry before supplying true. This flag is an attestation, not an Azure billing cap.')
@allowed([true])
param freePostgresVerified bool
param freeOfferExpiresOn string
param retireBy string
param location string = 'centralindia'
param namePrefix string = 'ams'
@secure()
@minLength(32)
param databaseAdminPassword string
@secure()
@minLength(32)
param appDatabasePassword string
@secure()
@minLength(32)
param sessionSecret string
@secure()
@minLength(32)
param handoffKey string
param smtpUsername string
@secure()
param smtpAppPassword string
@description('Temporary migration workstation IPv4. Remove this firewall rule after migrations and backups.')
param migrationIPv4 string

var suffix = uniqueString(resourceGroup().id)
var tags = {
  project: 'AMS'
  freeOfferExpiresOn: freeOfferExpiresOn
  retireBy: retireBy
  freePostgresVerified: string(freePostgresVerified)
}
var portals = ['user', 'platform', 'mobile']

// Fixed F1: no paid SKU parameter, autoscale, Always On, or paid telemetry.
resource plan 'Microsoft.Web/serverfarms@2025-03-01' = {
  name: '${namePrefix}-${suffix}-free'
  location: location
  tags: tags
  kind: 'linux'
  sku: { name: 'F1', tier: 'Free', capacity: 1 }
  properties: { reserved: true }
}

resource apps 'Microsoft.Web/sites@2025-03-01' = [for portal in portals: {
  name: '${namePrefix}-${suffix}-${portal}'
  location: location
  tags: tags
  kind: 'app,linux'
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    clientAffinityEnabled: false
    siteConfig: {
      linuxFxVersion: 'PYTHON|3.12'
      appCommandLine: 'python -m ams_api'
      alwaysOn: false
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      scmMinTlsVersion: '1.2'
      remoteDebuggingEnabled: false
    }
  }
}]

// PostgreSQL is free only while the verified offer covers all its meters.
resource database 'Microsoft.DBforPostgreSQL/flexibleServers@2025-08-01' = {
  name: '${namePrefix}-${suffix}-pg'
  location: location
  tags: tags
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    administratorLogin: 'ams_owner'
    administratorLoginPassword: databaseAdminPassword
    version: '17'
    storage: { storageSizeGB: 32, autoGrow: 'Disabled' }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: { publicNetworkAccess: 'Enabled' }
    authConfig: { passwordAuth: 'Enabled', activeDirectoryAuth: 'Disabled' }
  }
}

resource applicationDatabase 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2025-08-01' = {
  parent: database
  name: 'ams'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

resource extensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2025-08-01' = {
  parent: database
  name: 'azure.extensions'
  properties: { value: 'PGCRYPTO', source: 'user-override' }
}

resource requireTLS 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2025-08-01' = {
  parent: database
  name: 'require_secure_transport'
  properties: { value: 'on', source: 'user-override' }
}

var origins = [
  'https://${apps[0].properties.defaultHostName}'
  'https://${apps[1].properties.defaultHostName}'
  'https://${apps[2].properties.defaultHostName}'
]
resource settings 'Microsoft.Web/sites/config@2025-03-01' = [for i in range(0, length(portals)): {
  parent: apps[i]
  name: 'appsettings'
  properties: {
    NODE_ENV: 'production'
    DEV_AUTH: 'false'
    FRONTEND_DIST: 'frontend'
    PORT: '8000'
    SCM_DO_BUILD_DURING_DEPLOYMENT: 'true'
    ENABLE_ORYX_BUILD: 'true'
    DATABASE_URL: 'postgresql://ams_app:${uriComponent(appDatabasePassword)}@${database.properties.fullyQualifiedDomainName}:5432/ams?sslmode=verify-full'
    PLATFORM_SESSION_SECRET: sessionSecret
    CREDENTIAL_HANDOFF_KEY: handoffKey
    WEB_ORIGINS: join(origins, ',')
    USER_APP_ORIGIN: origins[0]
    PLATFORM_APP_ORIGIN: origins[1]
    MOBILE_APP_ORIGIN: origins[2]
    SMTP_HOST: 'smtp.gmail.com'
    SMTP_PORT: '587'
    SMTP_SECURITY: 'starttls'
    SMTP_USERNAME: smtpUsername
    SMTP_FROM: smtpUsername
    SMTP_PASSWORD: smtpAppPassword
  }
}]

// Exact app outbound IPs only; never use the allow-all-Azure 0.0.0.0 rule.
module firewall './firewall.bicep' = {
  name: 'ams-database-firewall'
  params: {
    databaseServerName: database.name
    migrationIPv4: migrationIPv4
    outboundIPs: union(
      split(apps[0].properties.possibleOutboundIpAddresses, ','),
      split(apps[1].properties.possibleOutboundIpAddresses, ','),
      split(apps[2].properties.possibleOutboundIpAddresses, ',')
    )
  }
}

output appNames array = [for i in range(0, length(portals)): apps[i].name]
output portalURLs array = origins
output databaseHost string = database.properties.fullyQualifiedDomainName
