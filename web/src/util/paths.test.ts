import { describe, expect, it } from 'vitest';
import { absBasename, basename, dirname, displayPath, extname, isWithin, joinPath, replacePrefix, validateName } from './paths';

describe('workspace paths', () => {
  it('splits and joins', () => {
    expect(basename('dp/lis.py')).toBe('lis.py');
    expect(dirname('dp/lis.py')).toBe('dp');
    expect(dirname('lis.py')).toBe('');
    expect(joinPath('', 'a.c')).toBe('a.c');
    expect(joinPath('dp', 'a.c')).toBe('dp/a.c');
  });

  it('reads extensions in lower case, and not from dotfiles', () => {
    expect(extname('Main.JAVA')).toBe('.java');
    expect(extname('.bashrc')).toBe('');
    expect(extname('Makefile')).toBe('');
  });

  it('knows what lies inside a folder', () => {
    expect(isWithin('dp/lis.py', 'dp')).toBe(true);
    expect(isWithin('dp', 'dp')).toBe(true);
    expect(isWithin('dpx/a', 'dp')).toBe(false);
    expect(isWithin('anything', '')).toBe(true);
  });

  it('moves paths when a folder is renamed', () => {
    expect(replacePrefix('dp/lis.py', 'dp', 'dyn')).toBe('dyn/lis.py');
    expect(replacePrefix('dp', 'dp', 'dyn')).toBe('dyn');
  });
});

describe('validateName', () => {
  it.each(['', ' ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a\u0001'])('rejects %j', (name) => {
    expect(validateName(name)).not.toBeNull();
  });

  it('accepts ordinary names', () => {
    expect(validateName('kadane.cpp')).toBeNull();
    expect(validateName('two pointers.py')).toBeNull();
  });
});

describe('absolute paths', () => {
  it('shows home as ~', () => {
    expect(displayPath('/home/me/code', '/home/me', '/')).toBe('~/code');
    expect(displayPath('/home/me', '/home/me', '/')).toBe('~');
    expect(displayPath('/home/meow', '/home/me', '/')).toBe('/home/meow');
    expect(displayPath('/srv/x', '', '/')).toBe('/srv/x');
  });

  it('takes the last segment', () => {
    expect(absBasename('/a/b', '/')).toBe('b');
    expect(absBasename('/a/b/', '/')).toBe('b');
    expect(absBasename('/', '/')).toBe('/');
  });
});
