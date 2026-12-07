# API Lens Validation Report

## Summary

| Total | Passed | Failed | Errors | Warnings | Skipped |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0 | 1 | 0 | 0 | 0 |

## Validation Details

| Contract | Endpoint | HTTP Status | Response Time | Result | Errors / Warnings |
| --- | --- | ---: | ---: | --- | --- |
| /home/unthinkable-lap/Desktop/Progata/api-lens/src/salesforce/contacts/contacts.v1.post.contract.yaml &gt; create contact | POST /services/apexrest/contacts | 400 | 805.23 ms | ❌ Failed | status: Expected HTTP 201, got 400 |

## Verbose SOQL Details

| Contract | # | Source | Time | Rows | Query |
| --- | ---: | --- | ---: | ---: | --- |
| /home/unthinkable-lap/Desktop/Progata/api-lens/src/salesforce/contacts/contacts.v1.post.contract.yaml &gt; create contact | 1 | fixture: contactId | 325.68 ms (round-trip) | 1 | SELECT Id FROM Contact WHERE Id = '003ak00002QR101AAD' LIMIT 1 |

---

Generated: 2026-12-03 09:17:24 UTC  
API Lens version: 0.1.0