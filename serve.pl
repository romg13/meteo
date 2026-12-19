#!/usr/bin/perl
# Serveur statique local pour tester la PWA : perl serve.pl  →  http://localhost:8792/
use strict; use warnings;
use HTTP::Daemon; use HTTP::Response; use HTTP::Status;
use File::Basename qw(dirname); use Cwd qw(abs_path);
my $PORT = $ENV{PORT} || 8792;
my $DIR  = dirname(abs_path($0));
my %T = (html=>'text/html; charset=utf-8', css=>'text/css', js=>'application/javascript', webmanifest=>'application/manifest+json',
         png=>'image/png', svg=>'image/svg+xml', json=>'application/json');
my $d = HTTP::Daemon->new(LocalAddr=>'127.0.0.1', LocalPort=>$PORT, ReuseAddr=>1) or die "Port $PORT : $!\n";
$| = 1; print "Serveur prêt : http://localhost:$PORT/\n";
while (my $c = $d->accept) {
  if (my $r = $c->get_request) {
    $c->force_last_request;
    my $p = $r->uri->path; $p = '/index.html' if $p eq '/'; $p =~ s/\.\.//g;
    my $f = "$DIR$p";
    if (-f $f && open(my $fh, '<:raw', $f)) {
      local $/; my $b = <$fh>; close $fh;
      my ($ext) = $f =~ /\.(\w+)$/;
      my $res = HTTP::Response->new(200);
      $res->header('Content-Type' => $T{$ext // ''} || 'application/octet-stream', 'Cache-Control' => 'no-cache');
      $res->content($b); $c->send_response($res);
    } else { $c->send_error(RC_NOT_FOUND) }
  }
  $c->close;
}
