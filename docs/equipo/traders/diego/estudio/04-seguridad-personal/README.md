# Fase 4 — Seguridad Personal (OpSec)

**Objetivo:** proteger el capital y la identidad mientras operás y estudiás.
Esta fase no tiene checkpoint — se implementa desde el día 1 y se mantiene siempre.

---

## Wallets

```
□ Hardware wallet (Ledger o Trezor) para cualquier holding real
  → Nunca conectar la hardware wallet a sitios desconocidos
  → Seed phrase OFFLINE, nunca foto, nunca cloud, nunca texto digital

□ Separación de wallets por propósito:
  → Wallet principal (hardware): holdings a largo plazo
  → Wallet operativa (MetaMask): trading, DeFi — con límite de fondos
  → Burner wallet (nueva por sesión): interactuar con proyectos nuevos/desconocidos
    → Si el proyecto roba fondos, solo perdés lo que tenías en la burner

□ Aprobar contratos conscientemente:
  → Antes de aprobar un "approve" en MetaMask, verificar:
    ¿Qué contrato estoy aprobando? ¿Por qué monto?
  → Nunca aprobar "unlimited" a contratos desconocidos
  → Revocar aprobaciones viejas: revoke.cash
```

---

## Exchanges y cuentas

```
□ 2FA en todos los exchanges — app (Google Authenticator / Authy), no SMS
  → SMS es vulnerable a SIM swapping — no usarlo como 2FA
□ Email dedicado solo para cripto — no compartido con otras cuentas
□ Contraseñas únicas por plataforma — gestor de contraseñas (Bitwarden)
□ Nunca conectar exchange API con permisos de retiro — solo lectura o trading
```

---

## OpSec para investigación on-chain

Cuando investigás proyectos potencialmente fraudulentos (como LAB), hay riesgos:

```
□ Nunca revelar públicamente qué posiciones tenés abiertas
  → Los equipos de tokens monitorean quién los shortea

□ Si publicás análisis on-chain públicamente:
  → Usar pseudónimo separado de tu identidad real
  → No vincular tu wallet real con la wallet que usás para investigar

□ Phishing — el vector de ataque más común contra investigadores:
  → Nunca abrir links de DMs en Twitter/Telegram de proyectos que investigás
  → Los equipos de scam envían "pruebas" con malware

□ Si encontrás evidencia de un exploit activo:
  → Reportar al protocolo via bug bounty antes de publicar (responsible disclosure)
  → Publicar sin avisar = quedarse con los fondos = ilegal en muchas jurisdicciones
```

---

## Recursos de referencia

- [revoke.cash](https://revoke.cash) — revocar aprobaciones de contratos
- [Scam Sniffer](https://scamsniffer.io) — detectar sitios de phishing
- [MetaMask Snaps](https://snaps.metamask.io) — extensiones de seguridad
