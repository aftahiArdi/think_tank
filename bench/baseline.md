# Baseline

2026-12-04, live image (music release), gunicorn `-w 1 --threads 8`, database copy, 8-thread i7-3615QM, load generator on the same machine.

## each
```
    14.3ms     25.7KB errors=0 /ideas
    16.5ms     93.0KB errors=0 /ideas?limit=200
     4.2ms     11.9KB errors=0 /feed
     3.4ms      0.3KB errors=0 /feed/starred
    14.3ms     22.4KB errors=0 /ideas/search?q=the
    10.9ms      4.1KB errors=0 /ideas/day-counts
     9.7ms      0.3KB errors=0 /ideas/random
    13.8ms      3.6KB errors=0 /ideas/rewind
    20.1ms     26.5KB errors=0 /ideas/on-this-day
     9.3ms      4.8KB errors=0 /ideas/starred
    20.7ms    411.1KB errors=0 /ideas/stats-data
    62.0ms      6.6KB errors=0 /stats/overview
     6.8ms      1.5KB errors=0 /stats/wrapped
    14.5ms      0.5KB errors=0 /leaderboard
     3.2ms      0.1KB errors=0 /categories
     3.1ms      0.4KB errors=0 /tags
     3.3ms      1.1KB errors=0 /moods
     3.1ms      0.1KB errors=0 /profile
     3.2ms      0.1KB errors=0 /capsules
     2.9ms      0.1KB errors=0 /notify/settings
     5.2ms     28.9KB errors=0 /ideas/by-date
     2.9ms      0.6KB errors=0 /ideas/<id>
     3.2ms      0.0KB errors=0 /ideas/<id>/thread
     2.5ms      0.0KB errors=0 /ideas/<id>/music
     3.9ms     10.3KB errors=0 /uploads/thumb
     7.2ms    814.6KB errors=0 /uploads
errors=0
```

## mix
```
c=  1    118 req/s p50=    4.9 p95=   20.0 p99=   59.5ms errors=0
c=  5    155 req/s p50=   15.4 p95=  125.2 p99=  236.4ms errors=0
c= 10    119 req/s p50=   41.9 p95=  357.1 p99=  713.2ms errors=0
c= 25    120 req/s p50=  152.5 p95=  542.7 p99=  841.6ms errors=0
c= 50    120 req/s p50=  330.3 p95=  750.1 p99= 1026.0ms errors=0
```

## After tasks 3-5: -w 4 --threads 4 (working-tree code mounted over the live image), two runs
```
c=  1     75 req/s p50=    9.7 p95=   35.2 p99=   49.9ms errors=0
c=  5    313 req/s p50=    9.5 p95=   42.6 p99=   70.6ms errors=0
c= 10    377 req/s p50=   18.1 p95=   68.4 p99=  112.6ms errors=0
c= 25    418 req/s p50=   49.4 p95=  131.5 p99=  181.1ms errors=0
c= 50    408 req/s p50=   91.9 p95=  372.0 p99=  419.8ms errors=0

c=  1     85 req/s p50=    8.3 p95=   29.5 p99=   50.2ms errors=0
c=  5    317 req/s p50=   10.0 p95=   42.8 p99=   70.5ms errors=0
c= 10    391 req/s p50=   17.7 p95=   70.8 p99=  119.8ms errors=0
c= 25    415 req/s p50=   45.5 p95=  142.6 p99=  189.9ms errors=0
c= 50    419 req/s p50=   94.2 p95=  255.5 p99=  297.4ms errors=0
```
`/stats/overview` single request: 62.0 ms before, 27.9 ms after (container); 51.9 → 20.9 ms on the host, identical JSON.

## Deployed image (2026-12-04, about 22:45), -w 4 --threads 4, single run
```
c=  1    103 req/s p50=    6.0 p95=   24.7 p99=   34.3ms errors=0
c=  5    288 req/s p50=   11.8 p95=   45.4 p99=   73.8ms errors=0
c= 10    267 req/s p50=   24.3 p95=  112.5 p99=  176.2ms errors=0
c= 25    351 req/s p50=   54.8 p95=  160.4 p99=  210.4ms errors=0
c= 50    362 req/s p50=  129.4 p95=  234.9 p99=  280.2ms errors=0
```
Memory shortly after restart: API 165 MiB.
