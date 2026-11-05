from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import urllib.request

images = {
    'headphones': 'photo-1546435770-a3e426bf472b',
    'camera': 'photo-1516035069371-29a1b244cc32',
    'sneakers': 'photo-1542291026-7eec264c27ff',
    'watch': 'photo-1523275335684-37898b6baf30',
    'chair': 'photo-1598300042247-d088f8ab3a91',
    'bag': 'photo-1553062407-98eeb64c6a62',
    'keyboard': 'photo-1587829741301-dc798b83add3',
    'phone': 'photo-1511707171634-5f897ff02aa9',
    'lamp': 'photo-1507473885765-e6ed057f782c',
    'speaker': 'photo-1608043152269-423dbba4e7e1',
}
assets = Path(__file__).parent / 'dist' / 'assets'

def download(item):
    name, photo = item
    request = urllib.request.Request(
        f'https://images.unsplash.com/{photo}?auto=format&fit=crop&w=900&q=85',
        headers={'User-Agent': 'Mozilla/5.0'},
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            (assets / f'{name}.jpg').write_bytes(response.read())
        return f'{name}: saved'
    except Exception as error:
        return f'{name}: {error}'

with ThreadPoolExecutor(max_workers=5) as pool:
    print('\n'.join(pool.map(download, images.items())))
