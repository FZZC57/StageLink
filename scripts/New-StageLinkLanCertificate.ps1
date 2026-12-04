#requires -Version 7.3
using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates

param([Parameter(Mandatory)][ipaddress]$LanIP)
$ErrorActionPreference = 'Stop'
$bytes = $LanIP.GetAddressBytes()
$isPrivate = $bytes.Length -eq 4 -and ($bytes[0] -eq 10 -or
    ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) -or
    ($bytes[0] -eq 192 -and $bytes[1] -eq 168))
if (-not $isPrivate -or -not (Get-NetIPAddress -AddressFamily IPv4 -IPAddress $LanIP.IPAddressToString -ErrorAction SilentlyContinue)) {
    throw '请使用本机局域网网卡的私有 IPv4 地址。'
}
$directory = Join-Path $PSScriptRoot '../data/lan-https'
if (Test-Path -LiteralPath $directory) {
    throw 'data/lan-https 已存在。可直接使用已有证书启动。重新签发前请先移走旧目录。'
}
$folder = New-Item -ItemType Directory -Path $directory
$acl = Get-Acl -LiteralPath $folder.FullName
$acl.SetAccessRuleProtection($true, $false)
$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
    $owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
Set-Acl -LiteralPath $folder.FullName -AclObject $acl
$caKey = [RSA]::Create(3072)
$serverKey = [RSA]::Create(2048)
$now = [DateTimeOffset]::UtcNow
$start = $now.AddMinutes(-15)
$label = 'StageLink LAN ' + $now.ToString('yyyy-MM-dd') + ' ' + [Guid]::NewGuid().ToString('N').Substring(0,6)
try {
    $caRequest = [CertificateRequest]::new("CN=$label", $caKey, 'SHA256', [RSASignaturePadding]::Pkcs1)
    $caRequest.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($true,$true,0,$true))
    $caRequest.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::KeyCertSign,$true))
    $caRequest.CertificateExtensions.Add([X509SubjectKeyIdentifierExtension]::new($caRequest.PublicKey,$false))
    $ca = $caRequest.CreateSelfSigned($start, $now.AddDays(31))
    $request = [CertificateRequest]::new("CN=$LanIP", $serverKey, 'SHA256', [RSASignaturePadding]::Pkcs1)
    $names = [SubjectAlternativeNameBuilder]::new()
    $names.AddIpAddress($LanIP)
    $request.CertificateExtensions.Add($names.Build())
    $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false,$false,0,$true))
    $usage = [X509KeyUsageFlags]::DigitalSignature -bor [X509KeyUsageFlags]::KeyEncipherment
    $request.CertificateExtensions.Add([X509KeyUsageExtension]::new($usage,$true))
    $eku = [OidCollection]::new()
    [void]$eku.Add([Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($eku,$false))
    $serial = [RandomNumberGenerator]::GetBytes(16)
    $server = $request.Create($ca, $start, $now.AddDays(30), $serial)
    $rootPath = Join-Path $folder.FullName 'StageLink-LAN-Root.cer'
    [IO.File]::WriteAllBytes($rootPath, $ca.RawData)
    [IO.File]::WriteAllText((Join-Path $folder.FullName 'server.pem'), $server.ExportCertificatePem())
    [IO.File]::WriteAllText((Join-Path $folder.FullName 'server-key.pem'), $serverKey.ExportPkcs8PrivateKeyPem())
    $profileId = [Guid]::NewGuid()
    $certId = [Guid]::NewGuid()
    $base64 = [Convert]::ToBase64String($ca.RawData)
    $profile = @"
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadVersion</key><integer>1</integer>
<key>PayloadIdentifier</key><string>local.stagelink.$profileId</string>
<key>PayloadUUID</key><string>$profileId</string>
<key>PayloadDisplayName</key><string>$label</string>
<key>PayloadContent</key><array><dict>
<key>PayloadType</key><string>com.apple.security.root</string>
<key>PayloadVersion</key><integer>1</integer>
<key>PayloadIdentifier</key><string>local.stagelink.$certId</string>
<key>PayloadUUID</key><string>$certId</string>
<key>PayloadDisplayName</key><string>$label</string>
<key>PayloadContent</key><data>$base64</data>
</dict></array></dict></plist>
"@
    [IO.File]::WriteAllText((Join-Path $folder.FullName 'StageLink-iPhone.mobileconfig'), $profile)
    [pscustomobject]@{ Name=$label; IP=$LanIP; Expires=$server.NotAfter; RootCertificate=$rootPath
        SHA256=$ca.GetCertHashString([HashAlgorithmName]::SHA256) }
} finally {
    if ($server) { $server.Dispose() }
    if ($ca) { $ca.Dispose() }
    $serverKey.Dispose()
    $caKey.Dispose()
}
